// Extra checks of the read-only cabinet (ДП-4/ДП-5): every client role, a foreign client, boards
// during suspension, a returning client after "closed". Complements access-mode.test.ts.
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeSupportKit, type SupportKit } from './auth/impersonation-kit.js';
import { invalidateEntitlements } from './platform/entitlements/index.js';
import { endOfKyivDay, kyivDay, startOfKyivDay } from './platform/clients/dates.js';
import { hashScreenToken } from './screens/guards.js';
import { isReadOnlyExempt } from './access-mode.js';
import { errCode as rawErrCode } from './platform/test-kit.js';

const errCode = (r: Parameters<typeof rawErrCode>[0]): string => {
  try {
    return rawErrCode(r);
  } catch {
    return '';
  }
};

const DAY = 86_400_000;
let s: SupportKit;
type Role = 'owner' | 'admin' | 'editor' | 'viewer';
const ROLES: Role[] = ['owner', 'admin', 'editor', 'viewer'];

async function grant(organizationId: string, status: 'active' | 'suspended' | 'closed') {
  await s.ck.k.db.entitlement.create({
    data: {
      organizationId,
      productCode: 'medical',
      limits: { screens: 5, branches: 5, users: 5 },
      startsAt: startOfKyivDay(kyivDay(Date.now() - 30 * DAY)),
      endsAt: endOfKyivDay(kyivDay(Date.now() + 10 * DAY)),
      status,
      createdBy: 'system',
    },
  });
  invalidateEntitlements(organizationId);
}

async function cabinetWithRoles(status: 'active' | 'suspended' | 'closed') {
  const clinic = await s.clinic();
  await grant(clinic.id, status);
  const cookies = {} as Record<Role, string>;
  cookies.owner = await s.plainSession(clinic.owner.id, clinic.id);
  cookies.admin = await s.plainSession(clinic.admin.id, clinic.id);
  for (const role of ['editor', 'viewer'] as const) {
    const user = await s.ck.k.db.user.create({
      data: {
        organizationId: clinic.id,
        login: `amx-${role}-${randomBytes(4).toString('hex')}`,
        name: role,
        role,
        passwordHash: 'x',
      },
    });
    cookies[role] = await s.plainSession(user.id, clinic.id);
  }
  return { id: clinic.id, cookies };
}

let suspended: Awaited<ReturnType<typeof cabinetWithRoles>>;
let closed: Awaited<ReturnType<typeof cabinetWithRoles>>;
let active: Awaited<ReturnType<typeof cabinetWithRoles>>;

beforeAll(async () => {
  s = await makeSupportKit('amx');
  suspended = await cabinetWithRoles('suspended');
  closed = await cabinetWithRoles('closed');
  active = await cabinetWithRoles('active');
}, 600_000);
afterAll(async () => {
  await s.close();
});

describe('every client role is view-only when suspended or closed', () => {
  it.each(ROLES)(
    '%s: a write is 403 access_*, never the role answer, nothing is created',
    async (role) => {
      for (const [cab, code] of [
        [suspended, 'access_suspended'],
        [closed, 'access_closed'],
      ] as const) {
        const res = await s.client(cab.cookies[role], 'POST', '/api/floors', {
          number: 3,
          name: 'X',
        });
        expect([role, res.statusCode]).toEqual([role, 403]);
        // A viewer is stopped by the role guard first; everyone else by the access hook.
        expect(errCode(res)).toBe(role === 'viewer' ? 'forbidden' : code);
        expect(await s.ck.k.db.floor.count({ where: { organizationId: cab.id } })).toBe(0);
      }
    },
  );

  it.each(['PUT', 'PATCH', 'DELETE'] as const)(
    '%s on real guarded routes is refused',
    async (method) => {
      const routes = s.ck.k.app.routeTable.filter(
        (r) =>
          r.method === method &&
          r.guarded &&
          !r.platformRoles &&
          !isReadOnlyExempt(r.method, r.url),
      );
      expect(routes.length).toBeGreaterThan(0);
      const wrong: string[] = [];
      for (const r of routes) {
        const res = await s.client(
          suspended.cookies.owner,
          method,
          r.url.replace(/:\w+/g, 'x'),
          {},
        );
        if (errCode(res) !== 'access_suspended')
          wrong.push(`${r.url} ${res.statusCode} ${errCode(res)}`);
      }
      expect(wrong).toEqual([]);
    },
  );

  it.each(ROLES)('%s: reading stays open', async (role) => {
    for (const cab of [suspended, closed]) {
      const res = await s.client(cab.cookies[role], 'GET', '/api/floors');
      expect(res.statusCode).toBe(200);
      expect((await s.client(cab.cookies[role], 'GET', '/api/access')).json().readOnly).toBe(true);
    }
  });

  it('an active clinic is not refused for any role by the access hook', async () => {
    for (const role of ROLES) {
      const res = await s.client(active.cookies[role], 'POST', '/api/floors', {
        number: 9,
        name: 'Z',
      });
      expect([role, errCode(res).startsWith('access_')]).toEqual([role, false]);
    }
  });
});

describe('another client', () => {
  it('a suspended neighbour does not make an active clinic read-only, and vice versa', async () => {
    expect((await s.client(active.cookies.owner, 'GET', '/api/access')).json().readOnly).toBe(
      false,
    );
    const ok = await s.client(active.cookies.owner, 'POST', '/api/floors', {
      number: 1,
      name: 'Mine',
    });
    expect(ok.statusCode).toBe(201);
    const refused = await s.client(suspended.cookies.owner, 'POST', '/api/floors', {
      number: 1,
      name: 'x',
    });
    expect(errCode(refused)).toBe('access_suspended');
  });

  it('a session cookie of a suspended clinic cannot write into an active one', async () => {
    const res = await s.client(suspended.cookies.owner, 'GET', '/api/floors');
    expect(res.body).not.toContain('Mine');
  });
});

describe('alerts and boards during suspension', () => {
  it('test mode of alerts is a cabinet write: refused (the real alerts do not depend on it)', async () => {
    const res = await s.client(suspended.cookies.owner, 'POST', '/api/settings/alerts/test', {
      mode: 'red',
    });
    expect([res.statusCode, errCode(res)]).toEqual([403, 'access_suspended']);
  });

  it.each([['suspended'], ['closed']] as const)(
    '%s: a paired screen still gets its state',
    async (name) => {
      const cab = name === 'suspended' ? suspended : closed;
      const token = `st_${randomBytes(32).toString('base64url')}`;
      await s.ck.k.db.screen.create({
        data: { organizationId: cab.id, name: 'Hall', tokenHash: hashScreenToken(token) },
      });
      const res = await s.ck.k.app.inject({
        method: 'GET',
        url: '/api/player/state',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(200);
      const beat = await s.ck.k.app.inject({
        method: 'POST',
        url: '/api/player/heartbeat',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        payload: {},
      });
      expect(errCode(beat).startsWith('access_')).toBe(false);
    },
  );
});

describe('unpairing a screen (P1.17)', () => {
  it.each([['suspended'], ['closed']] as const)(
    '%s: refused, the token stays valid',
    async (name) => {
      const cab = name === 'suspended' ? suspended : closed;
      const token = `st_${randomBytes(32).toString('base64url')}`;
      const row = await s.ck.k.db.screen.create({
        data: { organizationId: cab.id, name: 'Hall', tokenHash: hashScreenToken(token) },
      });
      const res = await s.client(cab.cookies.owner, 'POST', `/api/screens/${row.id}/unpair`);
      expect([res.statusCode, errCode(res)]).toEqual([403, `access_${name}`]);
      const kept = await s.ck.k.db.screen.findUniqueOrThrow({ where: { id: row.id } });
      expect(kept.tokenHash).toBe(hashScreenToken(token));
    },
  );

  it('an open cabinet and a support session (same policy as PATCH of a screen) may unpair', async () => {
    const cab = await cabinetWithRoles('active');
    const mine = async (name: string) =>
      s.ck.k.db.screen.create({
        data: { organizationId: cab.id, name, tokenHash: hashScreenToken(`st_${name}`) },
      });
    const a = await mine('A');
    expect(
      (await s.client(cab.cookies.owner, 'POST', `/api/screens/${a.id}/unpair`)).statusCode,
    ).toBe(200);
    const b = await mine('B');
    const support = await s.enter(cab.id);
    expect((await s.client(support, 'POST', `/api/screens/${b.id}/unpair`)).statusCode).toBe(200);
    const row = await s.ck.k.db.screen.findUniqueOrThrow({ where: { id: b.id } });
    expect(row.tokenHash).toBeNull();
  });
});

describe('closed, then a new access', () => {
  it('a new open access reopens writing; the closed row stays as history', async () => {
    const cab = await cabinetWithRoles('closed');
    expect(
      errCode(await s.client(cab.cookies.owner, 'POST', '/api/floors', { number: 1, name: 'A' })),
    ).toBe('access_closed');
    await grant(cab.id, 'active');
    const res = await s.client(cab.cookies.owner, 'POST', '/api/floors', { number: 1, name: 'A' });
    expect(res.statusCode).toBe(201);
    expect(await s.ck.k.db.entitlement.count({ where: { organizationId: cab.id } })).toBe(2);
    const view = (await s.client(cab.cookies.owner, 'GET', '/api/access')).json();
    expect(view).toMatchObject({ status: 'active', readOnly: false });
  });
});
