// Read-only cabinet of a suspended or closed access (ДП-4, ADR 0021): one hook, closed by default.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeSupportKit, type SupportKit } from './auth/impersonation-kit.js';
import { isUnsafeMethod } from './auth/impersonation-policy.js';
import { READ_ONLY_EXEMPT, isReadOnlyExempt } from './access-mode.js';
import { invalidateEntitlements } from './platform/entitlements/index.js';
import { endOfKyivDay, kyivDay, startOfKyivDay } from './platform/clients/dates.js';
import { errCode } from './platform/test-kit.js';

type Status = 'none' | 'trial' | 'active' | 'past_due' | 'suspended' | 'closed';
const STATUSES: Status[] = ['none', 'trial', 'active', 'past_due', 'suspended', 'closed'];
const DENIED: Partial<Record<Status, string>> = {
  suspended: 'access_suspended',
  closed: 'access_closed',
};

let s: SupportKit;
const cabinets = new Map<Status, { id: string; cookie: string; owner: string }>();
const DAY = 86_400_000;

async function grant(organizationId: string, status: Exclude<Status, 'none'>) {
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

beforeAll(async () => {
  s = await makeSupportKit('amode');
  for (const status of STATUSES) {
    const clinic = await s.clinic();
    if (status !== 'none') await grant(clinic.id, status);
    cabinets.set(status, {
      id: clinic.id,
      owner: clinic.owner.id,
      cookie: await s.plainSession(clinic.owner.id, clinic.id),
    });
  }
}, 600_000);
afterAll(async () => {
  await s.close();
});

const cabinet = (status: Status) => cabinets.get(status)!;
const key = (r: { method: string; url: string }) => `${r.method} ${r.url}`;
const unsafe = () =>
  s.ck.k.app.routeTable.filter((r) => r.guarded && !r.platformRoles && isUnsafeMethod(r.method));
const call = (cookie: string, r: { method: string; url: string }) =>
  s.ck.k.app.inject({
    method: r.method as 'POST',
    url: r.url.replace(/:\w+/g, 'x'),
    payload: '{"broken": ',
    headers: { 'content-type': 'application/json', origin: 'https://admin.example.org', cookie },
  });

describe('route table: every unsafe client route, every status', () => {
  const targets = () => unsafe().filter((r) => !isReadOnlyExempt(r.method, r.url));

  it('finds the routes (not an empty table)', () => {
    expect(targets().length).toBeGreaterThan(30);
  });

  it.each(STATUSES)('%s', async (status) => {
    const wrong: string[] = [];
    for (const r of targets()) {
      const res = await call(cabinet(status).cookie, r);
      const code = res.statusCode === 403 || res.statusCode === 400 ? errCode(res) : '';
      const denied = DENIED[status];
      // Refused before the body is read (a broken body would be 400 otherwise); allowed statuses
      // reach the route (any answer but an access refusal).
      const ok = denied ? res.statusCode === 403 && code === denied : !code.startsWith('access_');
      if (!ok) wrong.push(`${key(r)} -> ${res.statusCode} ${code}`);
    }
    expect(wrong).toEqual([]);
  });

  it('every guarded unsafe route under /api/auth/ is on the exempt list', () => {
    const auth = unsafe().filter((r) => r.url.startsWith('/api/auth/'));
    expect(auth.length).toBeGreaterThan(0);
    expect(auth.map(key).filter((k) => !READ_ONLY_EXEMPT.has(k))).toEqual([]);
    expect(isReadOnlyExempt('POST', '/api/auth/anything-new')).toBe(false);
  });

  it('exempt routes are known routes', () => {
    const known = new Set(s.ck.k.app.routeTable.map(key));
    expect([...READ_ONLY_EXEMPT].filter((k) => !known.has(k))).toEqual([]);
    expect(isReadOnlyExempt('POST', '/api/auth/logout')).toBe(true);
    expect(isReadOnlyExempt('POST', '/api/floors')).toBe(false);
  });
});

describe('what stays open in a read-only cabinet', () => {
  it.each(['suspended', 'closed'] as const)(
    '%s: reads, sign-out and the own password',
    async (status) => {
      const { cookie } = cabinet(status);
      const get = (url: string) => s.client(cookie, 'GET', url);
      for (const url of [
        '/api/doctors',
        '/api/floors',
        '/api/screens',
        '/api/languages',
        '/api/users',
      ]) {
        expect([url, (await get(url)).statusCode]).toEqual([url, 200]);
      }
      const password = await s.client(cookie, 'POST', '/api/account/password', {
        currentPassword: 'x',
      });
      expect([password.statusCode, errCode(password)]).not.toEqual([403, DENIED[status]]);
      const fresh = await s.plainSession(cabinet(status).owner, cabinet(status).id);
      const out = await s.client(fresh, 'POST', '/api/auth/logout');
      expect(out.statusCode).toBe(204);
    },
  );

  it.each(['suspended', 'closed'] as const)(
    '%s: nothing was changed by a refused write',
    async (status) => {
      const { cookie, id } = cabinet(status);
      const res = await s.client(cookie, 'POST', '/api/floors', { number: 1, name: 'F' });
      expect([res.statusCode, errCode(res)]).toEqual([403, DENIED[status]]);
      expect(await s.ck.k.db.floor.count({ where: { organizationId: id } })).toBe(0);
    },
  );

  it('no access record: unchanged, the cabinet works as before', async () => {
    const res = await s.client(cabinet('none').cookie, 'POST', '/api/floors', {
      number: 1,
      name: 'F',
    });
    expect(res.statusCode).toBe(201);
  });

  it('a future-start access after a closed one is view-only (R1.3)', async () => {
    const clinic = await s.clinic();
    const db = s.ck.k.db;
    const base = {
      organizationId: clinic.id,
      productCode: 'medical',
      limits: { screens: 5, branches: 5, users: 5 },
      createdBy: 'system',
    };
    await db.entitlement.create({
      data: {
        ...base,
        status: 'closed',
        startsAt: new Date(Date.now() - 90 * DAY),
        endsAt: new Date(Date.now() - 30 * DAY),
      },
    });
    await db.entitlement.create({
      data: {
        ...base,
        status: 'active',
        startsAt: new Date(Date.now() + 5 * DAY),
        endsAt: new Date(Date.now() + 90 * DAY),
      },
    });
    invalidateEntitlements(clinic.id);
    const cookie = await s.plainSession(clinic.owner.id, clinic.id);
    const res = await s.client(cookie, 'POST', '/api/floors', { number: 1, name: 'F' });
    expect([res.statusCode, errCode(res)]).toEqual([403, 'access_not_started']);
  });

  it('a support session is read-only too', async () => {
    const cookie = await s.enter(cabinet('suspended').id);
    const res = await s.client(cookie, 'PUT', '/api/appearance', {});
    expect([res.statusCode, errCode(res)]).toEqual([403, 'access_suspended']);
  });

  it('screens and the player are not behind the cabinet hook', async () => {
    const res = await s.ck.k.app.inject({
      method: 'POST',
      url: '/api/player/heartbeat',
      payload: { token: 'nope' },
      headers: { origin: 'https://admin.example.org' },
    });
    expect(errCode(res).startsWith('access_')).toBe(false);
  });

  it('the alerts service never reads the access; the boards filter it on the way out (ДП-5)', () => {
    const dir = join(__dirname, 'alerts');
    const offenders = readdirSync(dir)
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
      .filter((f) => /entitlement|access-mode/.test(readFileSync(join(dir, f), 'utf8')));
    expect(offenders).toEqual([]);
    // Only a closed access turns the boards' alerts off, nothing else.
    const gate = readFileSync(join(__dirname, 'screens', 'alert-gate.ts'), 'utf8')
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('//'))
      .join('\n');
    expect(gate).toMatch(/status === 'closed'/);
    expect(gate).not.toMatch(/suspended|past_due|trial/);
    expect(readFileSync(join(__dirname, 'app.ts'), 'utf8')).toMatch(/gateAlertsByAccess\(/);
  });
});

describe('GET /api/access', () => {
  const read = async (status: Status) => {
    const res = await s.client(cabinet(status).cookie, 'GET', '/api/access');
    expect(res.statusCode).toBe(200);
    return res.json() as Record<string, unknown>;
  };

  it.each(STATUSES)(
    '%s: only status, end, read-only flag, the suspension date and the option names',
    async (status) => {
      const body = await read(status);
      expect(Object.keys(body).sort()).toEqual([
        'endsAt',
        'options',
        'readOnly',
        'startsAt',
        'status',
        'support',
        'suspendsAt',
      ]);
      expect(body.status).toBe(status);
      expect(body.readOnly).toBe(status === 'suspended' || status === 'closed');
      expect(body.endsAt).toBe(
        status === 'none' ? null : endOfKyivDay(kyivDay(Date.now() + 10 * DAY)).toISOString(),
      );
      expect(body.suspendsAt === null).toBe(
        status !== 'past_due' && status !== 'trial' && status !== 'active',
      );
    },
  );

  it('needs a session', async () => {
    const res = await s.ck.k.app.inject({ method: 'GET', url: '/api/access' });
    expect(res.statusCode).toBe(401);
  });

  it('is read-only for a closed access, which no manual change reopens (final)', async () => {
    const { id } = cabinet('closed');
    const row = await s.ck.k.db.entitlement.findFirstOrThrow({ where: { organizationId: id } });
    const as = s.ck.as('owner');
    const back = await as('POST', `/clients/${id}/entitlements/${row.id}/status`, {
      status: 'active',
      reason: 'client paid',
    });
    expect([back.statusCode, errCode(back)]).toEqual([409, 'entitlement_closed_final']);
    expect((await read('closed')).status).toBe('closed');
    const write = await s.client(cabinet('closed').cookie, 'POST', '/api/floors', {
      number: 2,
      name: 'G',
    });
    expect(errCode(write)).toBe('access_closed');
  });
});
