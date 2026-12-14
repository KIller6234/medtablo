// СА-1: the dashboard of the superadmin. One read-only endpoint, owner and manager (ADR 0017).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { makeClientsKit, type ClientsKit } from '../clients/test-support.js';
import { EXPIRING_LIST_LIMIT } from './service.js';

const TAG = `dash-${randomUUID().slice(0, 8)}`;
// The test clock stands at 2026-12-08 10:00 UTC, the 8th in Kyiv.
const TODAY = '2026-12-08';

interface Expiring {
  clientId: string;
  client: string;
  product: string;
  status: string;
  endsOn: string;
  daysLeft: number;
}
interface Dash {
  generatedAt: string;
  today: string;
  failed: string[];
  clients: {
    total: number;
    withoutAccess: number;
    byStatus: Record<'trial' | 'active' | 'past_due' | 'suspended' | 'closed', number>;
  } | null;
  expiring: { within7: number; within30: number; items: Expiring[] } | null;
  screens: { paired: number; online: number; offline: number } | null;
  events?: { items: Array<Record<string, unknown>> } | null;
  services: {
    db: string;
    accessStatusJob: { enabled: boolean; stale: boolean };
    alerts: { status: string; problem: boolean };
    problems: string[];
  } | null;
}

let c: ClientsKit;
let before: Dash;
let after: Dash;
const ids: Record<string, string> = {};

const grant = (id: string, endsOn: string, over: object = {}) =>
  c.as('owner')('POST', `/clients/${id}/entitlements`, {
    productCode: 'medical',
    planId: null,
    kind: 'subscription',
    status: 'active',
    startsOn: '2026-12-01',
    endsOn,
    limits: { screens: 3, branches: 1, users: 5 },
    options: [],
    branchIds: [],
    priceKop: 0,
    discountPct: 0,
    note: '',
    reason: 'dashboard test',
    ...over,
  });

const read = async (who: 'owner' | 'manager' = 'owner') => {
  const res = await c.as(who)('GET', '/dashboard');
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as Dash;
};

beforeAll(async () => {
  c = await makeClientsKit('pdash');
  before = await read();
  const { db, now } = c.k;
  for (const key of ['d2', 'd7', 'd8', 'd30', 'd31', 'trial', 'susp', 'closed', 'none', 'gone']) {
    ids[key] = await c.client({ name: `${TAG} ${key} ${'Довга назва клієнта '.repeat(4)}` });
  }
  await grant(ids.d2!, '2026-12-10');
  await grant(ids.d7!, '2026-12-15');
  await grant(ids.d8!, '2026-12-16');
  await grant(ids.d30!, '2027-01-07');
  await grant(ids.d31!, '2027-01-08');
  await grant(ids.trial!, '2026-12-12', { status: 'trial' });
  await grant(ids.susp!, '2026-12-12');
  await grant(ids.closed!, '2026-12-12');
  await db.entitlement.updateMany({
    where: { organizationId: ids.susp! },
    data: { status: 'suspended' },
  });
  await db.entitlement.updateMany({
    where: { organizationId: ids.closed! },
    data: { status: 'closed' },
  });
  // An access that was already due yesterday is not "expiring".
  await db.organization.update({ where: { id: ids.gone! }, data: { deletedAt: new Date(now()) } });
  await grant(ids.gone!, '2026-12-12');
  // Screens: paired online, paired offline, never seen, unpaired; and one of a deleted client.
  const screen = (organizationId: string, name: string, over: object) =>
    db.screen.create({ data: { organizationId, name, ...over } });
  await screen(ids.d2!, 'on', { tokenHash: `${TAG}-on`, lastSeenAt: new Date(now() - 10_000) });
  await screen(ids.d2!, 'off', {
    tokenHash: `${TAG}-off`,
    lastSeenAt: new Date(now() - 3_600_000),
  });
  await screen(ids.d2!, 'never', { tokenHash: `${TAG}-never` });
  await screen(ids.d2!, 'new', { pairCode: '918273' });
  await screen(ids.gone!, 'gone', { tokenHash: `${TAG}-gone`, lastSeenAt: new Date(now()) });
  after = await read();
}, 600_000);
afterAll(async () => {
  await c.close();
});

describe('GET /api/platform/dashboard: access', () => {
  it('needs a platform session', async () => {
    expect((await c.as(null)('GET', '/dashboard')).statusCode).toBe(401);
  });

  it('is in the route table behind platformGuard(owner, manager)', () => {
    const row = c.k.app.routeTable.find((r) => r.url === '/api/platform/dashboard');
    expect(row?.platformRoles).toEqual(['owner', 'manager']);
  });

  it('is read only: no write method exists', async () => {
    for (const method of ['POST', 'PATCH', 'DELETE'] as const) {
      const res = await c.as('owner')(method, '/dashboard', {});
      expect([403, 404, 405], method).toContain(res.statusCode);
    }
  });

  it('is never cached', async () => {
    const res = await c.as('owner')('GET', '/dashboard');
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('a client cookie is no platform session', async () => {
    const res = await c.k.app.inject({
      method: 'GET',
      url: '/api/platform/dashboard',
      headers: { cookie: 'medtablo_cabinet=abc' },
    });
    expect(res.statusCode).toBe(401);
  });
});

describe('GET /api/platform/dashboard: numbers', () => {
  it('counts clients by access status and those without access', () => {
    const d = (k: keyof NonNullable<Dash['clients']>['byStatus']) =>
      after.clients!.byStatus[k] - before.clients!.byStatus[k];
    // d2, d7, d8, d30, d31 are active; trial; susp; closed.
    expect(d('active')).toBe(5);
    expect(d('trial')).toBe(1);
    expect(d('suspended')).toBe(1);
    expect(d('closed')).toBe(1);
    expect(d('past_due')).toBe(0);
    // `none` has no access; `gone` is deleted and is not counted anywhere.
    expect(after.clients!.withoutAccess - before.clients!.withoutAccess).toBe(1);
    expect(after.clients!.total - before.clients!.total).toBe(9);
  });

  it('lists accesses that end in 30 days, soonest first, and counts 7 and 30 days', () => {
    expect(after.expiring!.within7 - before.expiring!.within7).toBe(3); // d2, d7, trial
    expect(after.expiring!.within30 - before.expiring!.within30).toBe(5); // + d8, d30
    const mine = after.expiring!.items.filter((i) => i.client.startsWith(TAG));
    expect(mine.map((i) => i.clientId)).toEqual([ids.d2, ids.trial, ids.d7, ids.d8, ids.d30]);
    const ends = after.expiring!.items.map((i) => i.endsOn);
    expect(ends).toEqual([...ends].sort());
    const d2 = mine.find((i) => i.clientId === ids.d2)!;
    expect(d2).toMatchObject({ endsOn: '2026-12-10', daysLeft: 2, status: 'active' });
    expect(mine.map((i) => i.clientId)).not.toContain(ids.d31);
    expect(mine.map((i) => i.clientId)).not.toContain(ids.susp);
    expect(mine.map((i) => i.clientId)).not.toContain(ids.closed);
    expect(mine.map((i) => i.clientId)).not.toContain(ids.gone);
    expect(after.today).toBe(TODAY);
  });

  it('counts paired screens only, and not those of a deleted client', () => {
    const s = (k: 'paired' | 'online' | 'offline') => after.screens![k] - before.screens![k];
    expect(s('paired')).toBe(3);
    expect(s('online')).toBe(1);
    expect(s('offline')).toBe(2);
  });

  it('reports the services without error text', () => {
    expect(after.services).toMatchObject({
      db: 'ok',
      accessStatusJob: { stale: false },
      alerts: { problem: false },
    });
    expect(after.failed).toEqual([]);
  });
});

describe('GET /api/platform/dashboard: events and the roles', () => {
  it('shows the owner the latest platform events without before/after, ip or ids of users', async () => {
    const items = after.events!.items;
    expect(items.length).toBeGreaterThan(0);
    expect(items.length).toBeLessThanOrEqual(10);
    for (const item of items) {
      expect(Object.keys(item).sort()).toEqual(
        ['action', 'actor', 'actorType', 'at', 'client', 'id', 'reason'].sort(),
      );
    }
    expect(items.some((i) => (i.client as { name: string } | null)?.name.startsWith(TAG))).toBe(
      true,
    );
  });

  it('keeps the journal to the owner: the manager gets no events at all', async () => {
    const d = await read('manager');
    expect('events' in d).toBe(false);
    expect(d.clients).not.toBeNull();
    expect(d.services).not.toBeNull();
  });

  it('never carries pairing codes, token hashes or secrets', async () => {
    const res = await c.as('owner')('GET', '/dashboard');
    expect(res.body).not.toContain('918273');
    expect(res.body).not.toContain(`${TAG}-on`);
    expect(res.body).not.toMatch(/tokenHash|pairCode|passwordHash|totp/i);
  });
});

describe('GET /api/platform/dashboard: a failing block does not fail the page', () => {
  it('marks the services block as failed and returns the rest', async () => {
    const k = c.k;
    const original = k.app.monitoring.snapshot;
    k.app.monitoring.snapshot = () => Promise.reject(new Error('boom: secret detail'));
    try {
      const res = await c.as('owner')('GET', '/dashboard');
      expect(res.statusCode).toBe(200);
      const d = res.json() as Dash;
      expect(d.services).toBeNull();
      expect(d.failed).toEqual(['services']);
      expect(d.clients).not.toBeNull();
      expect(res.body).not.toContain('secret detail');
    } finally {
      k.app.monitoring.snapshot = original;
    }
  });
});

describe('GET /api/platform/dashboard: many clients', () => {
  it('counts them all but lists a bounded number of rows', async () => {
    const { db } = c.k;
    const N = EXPIRING_LIST_LIMIT + 15;
    const orgs = Array.from({ length: N }, (_, i) => ({
      id: `org_${TAG}_${i}`,
      name: `${TAG} bulk ${i}`,
    }));
    await db.organization.createMany({ data: orgs });
    c.created.push(...orgs.map((o) => o.id));
    await db.entitlement.createMany({
      data: orgs.map((o) => ({
        organizationId: o.id,
        productCode: 'medical',
        limits: { screens: 1, branches: 1, users: 1 },
        startsAt: new Date('2026-12-01T00:00:00Z'),
        endsAt: new Date('2026-12-20T21:59:59.999Z'),
        status: 'active' as const,
        createdBy: 'system',
      })),
    });
    const d = await read();
    expect(d.expiring!.items.length).toBeLessThanOrEqual(EXPIRING_LIST_LIMIT);
    expect(d.expiring!.within30 - after.expiring!.within30).toBe(N);
    expect(d.clients!.byStatus.active - after.clients!.byStatus.active).toBe(N);
  });
});

describe('GET /api/platform/dashboard: other roles, sessions and methods', () => {
  it('refuses tech, support and accountant even with a session made by hand', async () => {
    for (const role of ['tech', 'support', 'accountant'] as const) {
      const user = await c.k.user(`dash-${role}`, 'owner');
      const cookie = await c.k.session(user);
      await c.k.db.platformUser.update({ where: { id: user.id }, data: { role } });
      const res = await c.k.app.inject({
        method: 'GET',
        url: '/api/platform/dashboard',
        headers: { origin: 'https://super.example.org', cookie },
      });
      expect(res.statusCode, role).toBe(403);
      expect(res.body).not.toContain('clients');
    }
  });

  it('a disabled user loses the dashboard at once (401)', async () => {
    const user = await c.k.user('dash-disabled', 'manager');
    const cookie = await c.k.session(user);
    const call = () =>
      c.k.app.inject({
        method: 'GET',
        url: '/api/platform/dashboard',
        headers: { origin: 'https://super.example.org', cookie },
      });
    expect((await call()).statusCode).toBe(200);
    await c.k.db.platformUser.update({ where: { id: user.id }, data: { disabledAt: new Date() } });
    expect((await call()).statusCode).toBe(401);
  });

  it('HEAD is guarded like GET and has no body; OPTIONS gives no data', async () => {
    const owner = await c.k.user('dash-head', 'owner');
    const cookie = await c.k.session(owner);
    const call = (method: 'HEAD' | 'OPTIONS', withCookie: boolean) =>
      c.k.app.inject({
        method,
        url: '/api/platform/dashboard',
        headers: { origin: 'https://super.example.org', ...(withCookie ? { cookie } : {}) },
      });
    const head = await call('HEAD', true);
    expect(head.statusCode).toBe(200);
    expect(head.body).toBe('');
    expect((await call('HEAD', false)).statusCode).toBe(401);
    expect((await call('OPTIONS', true)).body).not.toContain('"clients"');
    expect((await call('OPTIONS', false)).body).not.toContain('"clients"');
  });
});

describe('GET /api/platform/dashboard: failing blocks', () => {
  it('a failing clients block is null and named; the rest stays', async () => {
    const spy = vi.spyOn(c.k.db, '$queryRaw').mockRejectedValueOnce(new Error('boom clients'));
    try {
      const res = await c.as('owner')('GET', '/dashboard');
      const d = res.json() as Dash;
      expect(res.statusCode).toBe(200);
      expect(d.clients).toBeNull();
      expect(d.failed).toEqual(['clients']);
      expect(d.expiring).not.toBeNull();
      expect(res.body).not.toContain('boom');
    } finally {
      spy.mockRestore();
    }
  });

  it('a failing events block is null for the owner and absent for the manager', async () => {
    const spy = vi.spyOn(c.k.db.auditLog, 'findMany').mockRejectedValue(new Error('boom events'));
    try {
      const owner = (await c.as('owner')('GET', '/dashboard')).json() as Dash;
      expect(owner.events).toBeNull();
      expect(owner.failed).toEqual(['events']);
      expect(owner.clients).not.toBeNull();
      const manager = (await c.as('manager')('GET', '/dashboard')).json() as Dash;
      expect('events' in manager).toBe(false);
      expect(manager.failed).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('GET /api/platform/dashboard: rate limit', () => {
  it('answers 429 after the limit, and counts refused requests too', async () => {
    const k = await makeClientsKit('pdashlim', {
      platform: { dashboardRateLimit: { max: 2, timeWindowMs: 60_000 } },
    });
    try {
      for (let i = 0; i < 2; i++)
        expect((await k.as(null)('GET', '/dashboard')).statusCode).toBe(401);
      expect((await k.as(null)('GET', '/dashboard')).statusCode).toBe(429);
      expect((await k.as('owner')('GET', '/dashboard')).statusCode).toBe(429);
    } finally {
      await k.close();
    }
  });

  it('limits a signed-in user too: the third call is refused', async () => {
    const k = await makeClientsKit('pdashlim2', {
      platform: { dashboardRateLimit: { max: 2, timeWindowMs: 60_000 } },
    });
    try {
      const a = await k.as('owner')('GET', '/dashboard');
      expect(a.statusCode).toBe(200);
      const b = await k.as('owner')('GET', '/dashboard');
      expect(b.statusCode).toBe(200);
      expect((await k.as('owner')('GET', '/dashboard')).statusCode).toBe(429);
    } finally {
      await k.close();
    }
  });
});
