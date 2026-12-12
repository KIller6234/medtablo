// R1.3: a new access that has not started yet after a CLOSED one: the cabinet is view-only (same
// write guard as suspended), the alerts of the boards stay on. Complements access-mode.test.ts.
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeSupportKit, type SupportKit } from './auth/impersonation-kit.js';
import { isUnsafeMethod } from './auth/impersonation-policy.js';
import { isReadOnlyExempt } from './access-mode.js';
import { endOfKyivDay, kyivDay, startOfKyivDay } from './platform/clients/dates.js';
import { invalidateEntitlements } from './platform/entitlements/index.js';
import { errCode as rawErrCode, START } from './platform/test-kit.js';

const errCode = (r: Parameters<typeof rawErrCode>[0]): string => {
  try {
    return rawErrCode(r);
  } catch {
    return '';
  }
};

// The app of the kit runs on a fixed clock (START), so the start days are counted from it.
const DAY = 86_400_000;
type Role = 'owner' | 'admin' | 'editor' | 'viewer';
const ROLES: Role[] = ['owner', 'admin', 'editor', 'viewer'];
let s: SupportKit;

async function rows(organizationId: string, opts: { closedBefore: boolean; startInDays: number }) {
  const base = {
    organizationId,
    productCode: 'medical',
    limits: { screens: 5, branches: 5, users: 5 },
    createdBy: 'system',
  };
  const db = s.ck.k.db;
  if (opts.closedBefore) {
    await db.entitlement.create({
      data: {
        ...base,
        status: 'closed',
        startsAt: new Date(Date.now() - 90 * DAY),
        endsAt: new Date(Date.now() - 30 * DAY),
      },
    });
  }
  await db.entitlement.create({
    data: {
      ...base,
      status: 'active',
      startsAt: startOfKyivDay(kyivDay(START + opts.startInDays * DAY)),
      endsAt: endOfKyivDay(kyivDay(START + (opts.startInDays + 90) * DAY)),
    },
  });
  invalidateEntitlements(organizationId);
}

async function cabinet(opts: { closedBefore: boolean; startInDays: number }) {
  const clinic = await s.clinic();
  await rows(clinic.id, opts);
  const cookies = {} as Record<Role, string>;
  cookies.owner = await s.plainSession(clinic.owner.id, clinic.id);
  cookies.admin = await s.plainSession(clinic.admin.id, clinic.id);
  for (const role of ['editor', 'viewer'] as const) {
    const user = await s.ck.k.db.user.create({
      data: {
        organizationId: clinic.id,
        login: `ans-${role}-${randomBytes(4).toString('hex')}`,
        name: role,
        role,
        passwordHash: 'x',
      },
    });
    cookies[role] = await s.plainSession(user.id, clinic.id);
  }
  return { id: clinic.id, cookies, startsOn: kyivDay(START + opts.startInDays * DAY) };
}

type Cab = Awaited<ReturnType<typeof cabinet>>;
let soon: Cab;
let far: Cab;
let firstTime: Cab;
let other: Cab;

beforeAll(async () => {
  s = await makeSupportKit('ans');
  soon = await cabinet({ closedBefore: true, startInDays: 5 });
  far = await cabinet({ closedBefore: true, startInDays: 3000 });
  firstTime = await cabinet({ closedBefore: false, startInDays: 5 });
  other = await cabinet({ closedBefore: true, startInDays: -1 });
}, 600_000);
afterAll(async () => {
  await s.close();
});

describe('not_started after closed: the same write guard as suspended', () => {
  it.each(ROLES)('%s: a write is 403, nothing is created', async (role) => {
    const res = await s.client(soon.cookies[role], 'POST', '/api/floors', { number: 1, name: 'A' });
    expect(res.statusCode).toBe(403);
    // A viewer is stopped by the role guard first; everyone else by the access hook.
    expect(errCode(res)).toBe(role === 'viewer' ? 'forbidden' : 'access_not_started');
    expect(await s.ck.k.db.floor.count({ where: { organizationId: soon.id } })).toBe(0);
  });

  it.each(ROLES)('%s: reading stays open', async (role) => {
    expect((await s.client(soon.cookies[role], 'GET', '/api/floors')).statusCode).toBe(200);
    expect((await s.client(soon.cookies[role], 'GET', '/api/doctors')).statusCode).toBe(200);
  });

  it('every unsafe guarded client route is refused before the body is read', async () => {
    const routes = s.ck.k.app.routeTable.filter(
      (r) =>
        r.guarded &&
        !r.platformRoles &&
        isUnsafeMethod(r.method) &&
        !isReadOnlyExempt(r.method, r.url),
    );
    expect(routes.length).toBeGreaterThan(30);
    const wrong: string[] = [];
    for (const r of routes) {
      const res = await s.ck.k.app.inject({
        method: r.method as 'POST',
        url: r.url.replace(/:\w+/g, 'x'),
        payload: '{"broken": ',
        headers: {
          'content-type': 'application/json',
          origin: 'https://admin.example.org',
          cookie: soon.cookies.owner,
        },
      });
      if (res.statusCode !== 403 || errCode(res) !== 'access_not_started') {
        wrong.push(`${r.method} ${r.url} -> ${res.statusCode} ${errCode(res)}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it('sign-out and the own password stay open (the exempt list)', async () => {
    const password = await s.client(soon.cookies.owner, 'POST', '/api/account/password', {
      currentPassword: 'x',
    });
    expect(errCode(password)).not.toBe('access_not_started');
    const fresh = await s.plainSession(
      (await s.ck.k.db.user.findFirstOrThrow({ where: { organizationId: soon.id, role: 'owner' } }))
        .id,
      soon.id,
    );
    expect((await s.client(fresh, 'POST', '/api/auth/logout')).statusCode).toBe(204);
  });

  it('a support session is view-only too', async () => {
    const cookie = await s.enter(soon.id);
    const res = await s.client(cookie, 'PUT', '/api/appearance', {});
    expect([res.statusCode, errCode(res)]).toEqual([403, 'access_not_started']);
  });
});

describe('GET /api/access for a not-started access', () => {
  const read = async (cab: Cab) =>
    (await s.client(cab.cookies.owner, 'GET', '/api/access')).json() as Record<string, unknown>;

  it('is read-only and tells the start date (the Kyiv day of the access)', async () => {
    const view = await read(soon);
    expect(view.readOnly).toBe(true);
    expect(view.startsAt).toBe(startOfKyivDay(soon.startsOn).toISOString());
  });

  it('a far date (years ahead) is passed as it is', async () => {
    const view = await read(far);
    expect(view.readOnly).toBe(true);
    expect(view.startsAt).toBe(startOfKyivDay(far.startsOn).toISOString());
    expect(kyivDay(Date.parse(String(view.startsAt)))).toBe(far.startsOn);
  });

  it.each(ROLES)('%s sees the same', async (role) => {
    const view = (await s.client(soon.cookies[role], 'GET', '/api/access')).json();
    expect(view).toMatchObject({ readOnly: true });
    expect(view.startsAt).toBeTruthy();
  });

  it('a started access has no start date and is not read-only', async () => {
    const view = await read(other);
    expect(view).toMatchObject({ readOnly: false, startsAt: null });
  });

  it('a first access of a new client that starts later does NOT lock the cabinet', async () => {
    const view = await read(firstTime);
    expect(view).toMatchObject({ readOnly: false, startsAt: null });
    const res = await s.client(firstTime.cookies.owner, 'POST', '/api/floors', {
      number: 1,
      name: 'A',
    });
    expect(res.statusCode).toBe(201);
  });
});

describe('a foreign client is not affected', () => {
  it("another clinic's not-started access does not lock this one", async () => {
    const res = await s.client(other.cookies.owner, 'POST', '/api/floors', {
      number: 1,
      name: 'A',
    });
    expect(res.statusCode).toBe(201);
    expect((await s.client(soon.cookies.owner, 'GET', '/api/access')).json().readOnly).toBe(true);
  });

  it('the cookie of a locked clinic never opens writes for another one', async () => {
    const res = await s.client(soon.cookies.owner, 'POST', '/api/floors', { number: 2, name: 'B' });
    expect(errCode(res)).toBe('access_not_started');
    expect(await s.ck.k.db.floor.count({ where: { organizationId: other.id, number: 2 } })).toBe(0);
  });
});

describe('the start day arrives', () => {
  it('after the start the cabinet works again, with no code change', async () => {
    const cab = await cabinet({ closedBefore: true, startInDays: 5 });
    expect(
      errCode(await s.client(cab.cookies.owner, 'POST', '/api/floors', { number: 1, name: 'A' })),
    ).toBe('access_not_started');
    await s.ck.k.db.entitlement.updateMany({
      where: { organizationId: cab.id, status: 'active' },
      data: { startsAt: new Date(START - DAY) },
    });
    invalidateEntitlements(cab.id);
    const res = await s.client(cab.cookies.owner, 'POST', '/api/floors', { number: 1, name: 'A' });
    expect(res.statusCode).toBe(201);
  });
});
