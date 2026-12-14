import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { purgeAuditLog } from '../../../../tests/support/purge-platform-audit.js';
import { buildApp, type BuildAppOptions } from '../app.js';
import { guard } from '../auth/index.js';
import { hashPassword } from '../auth/passwords.js';
import { loadConfig } from '../config.js';
import { createPrisma, type PrismaClient } from '../db.js';
import { truncateLogin } from './index.js';
import { MAX_DETAILS_SIZE, redactDetails, sanitizeDetails } from './redact.js';
import { forOrganization, NOOP_HOOKS } from '../tenant.js';

const ORIGIN = 'https://admin.example.org';
const PASSWORD = 'correct horse battery staple';
const db = createPrisma();
const ids = { org: '', other: '', admin: '', editor: '', viewer: '', otherAdmin: '' };
const L = {
  admin: 'audit-test-admin',
  editor: 'audit-test-editor',
  viewer: 'audit-test-viewer',
  otherAdmin: 'audit-test-other',
};

let app: FastifyInstance | undefined;

async function make(over: Partial<BuildAppOptions> = {}) {
  const config = loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent', CORS_ORIGINS: ORIGIN });
  app = await buildApp({
    apiRateLimit: { read: 1_000_000, write: 1_000_000 }, // the global limit has its own test
    config,
    db,
    checkDb: async () => {},
    ...over,
    auth: {
      loginRateLimit: { max: 1000, timeWindowMs: 60_000 },
      authRateLimit: { max: 1000, timeWindowMs: 60_000 },
      ...over.auth,
    },
  });
  const edit = { onRequest: guard('admin', 'editor') };
  app.post('/api/_t/items', edit, async (_req, reply) => reply.status(201).send({ ok: true }));
  app.patch('/api/_t/items/:id', edit, async () => ({ ok: true }));
  app.delete('/api/_t/items/:id', edit, async (_req, reply) => reply.status(204).send());
  app.put('/api/_t/items/:id', edit, async () => ({ ok: true }));
  app.post('/api/_t/floors/:floorId/rooms', edit, async (req) => {
    req.audit = { entityId: (req.params as { floorId: string }).floorId };
    return { ok: true };
  });
  app.post('/api/_t/floors/:floorId/plain', edit, async () => ({ ok: true }));
  app.post('/api/_t/empty', edit, async (_req, reply) => reply.status(204).send());
  app.get('/api/_t/items', edit, async () => ({ ok: true }));
  app.post('/api/_t/bad', edit, async (_req, reply) => reply.status(400).send({ no: 1 }));
  app.post('/api/_t/boom', edit, async () => {
    throw new Error('boom');
  });
  app.post('/api/_t/custom', edit, async (req) => {
    req.audit = {
      entity: 'settings',
      action: 'update',
      entityId: 'x1',
      details: { section: 'alerts', password: 'p', nested: { token: 't', ok: 1 } },
    };
    return { ok: true };
  });
  return app;
}

const headers = (cookie?: string) => ({ origin: ORIGIN, ...(cookie ? { cookie } : {}) });
async function signIn(a: FastifyInstance, login: string): Promise<string> {
  const res = await a.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { login, password: PASSWORD },
    headers: headers(),
  });
  expect(res.statusCode).toBe(200);
  const raw = ([] as string[]).concat(res.headers['set-cookie'] as string | string[]);
  return raw[0]!.split(';')[0]!;
}
const call = (
  a: FastifyInstance,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  url: string,
  cookie?: string,
  payload?: object,
) => a.inject({ method, url, headers: headers(cookie), ...(payload ? { payload } : {}) });
const rows = (organizationId = ids.org, where: object = {}) =>
  db.auditLog.findMany({ where: { organizationId, ...where }, orderBy: { createdAt: 'asc' } });
const failLogin = (a: FastifyInstance, login: string) =>
  a.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { login, password: 'wrong' },
    headers: headers(),
  });
/** The audit write runs in onResponse (after the reply); give it a tick. */
const settle = async () => {
  await app?.auditIdle();
};

beforeAll(async () => {
  await (await make()).close();
  const org = await db.organization.create({ data: { name: 'Audit test clinic' } });
  const other = await db.organization.create({ data: { name: 'Audit test other clinic' } });
  ids.org = org.id;
  ids.other = other.id;
  const passwordHash = await hashPassword(PASSWORD);
  for (const role of ['admin', 'editor', 'viewer'] as const) {
    ids[role] = (
      await db.user.create({
        data: { organizationId: org.id, login: L[role], passwordHash, role, name: role },
      })
    ).id;
  }
  ids.otherAdmin = (
    await db.user.create({
      data: { organizationId: other.id, login: L.otherAdmin, passwordHash, role: 'admin' },
    })
  ).id;
}, 600_000);

afterEach(async () => {
  await app?.close();
  app = undefined;
  await db.auditLog.deleteMany({ where: { organizationId: { in: [ids.org, ids.other] } } });
  await db.user.updateMany({
    where: { organizationId: ids.org },
    data: { failedAttempts: 0, lockedUntil: null },
  });
});

afterAll(async () => {
  const all = [ids.org, ids.other];
  await db.auditLog.deleteMany({ where: { organizationId: { in: all } } });
  await db.session.deleteMany({ where: { organizationId: { in: all } } });
  await db.user.deleteMany({ where: { organizationId: { in: all } } });
  await db.organization.deleteMany({ where: { id: { in: all } } });
  await db.$disconnect();
});

describe('redactDetails', () => {
  it('replaces secret keys at any depth, case-insensitively', () => {
    expect(
      redactDetails({
        Password: 'a',
        a: { Authorization: 'b', list: [{ cookie: 'c', ok: 1 }] },
        apiKey: 'd',
        secret: 'e',
        token: 'f',
        monkey: 'g',
        sortKey: 's',
        deep: { pairCode: '123456', x: { Authorization: 'z', queueKey: 'q' } },
        keep: 'x',
      }),
    ).toEqual({
      Password: '[redacted]',
      a: { Authorization: '[redacted]', list: [{ cookie: '[redacted]', ok: 1 }] },
      apiKey: '[redacted]',
      secret: '[redacted]',
      token: '[redacted]',
      monkey: 'g',
      sortKey: 's',
      deep: { pairCode: '[redacted]', x: { Authorization: '[redacted]', queueKey: '[redacted]' } },
      keep: 'x',
    });
  });
});

describe('details size limits', () => {
  it('cuts long strings and caps serialized size with a marker', () => {
    const cut = redactDetails({ s: 'x'.repeat(500) }) as { s: string };
    expect(cut.s.length).toBeLessThan(300);
    expect(cut.s.endsWith('[truncated]')).toBe(true);
    const big = sanitizeDetails(
      Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`k${i}`, 'v'.repeat(100)])),
    );
    expect(JSON.stringify(big).length).toBeLessThanOrEqual(MAX_DETAILS_SIZE);
    expect(big).toMatchObject({ truncated: '[truncated]' });
    expect(sanitizeDetails({ a: 1 })).toEqual({ a: 1 });
  });
});

describe('append-only AuditLog', () => {
  it('scoped client forbids update/delete operations', async () => {
    const row = await db.auditLog.create({
      data: { organizationId: ids.org, actor: 'seed', action: 'update' },
    });
    const scoped = forOrganization(db, ids.org, NOOP_HOOKS);
    await expect(
      scoped.auditLog.update({ where: { id: row.id }, data: { actor: 'x' } }),
    ).rejects.toThrow(/append-only/);
    await expect(scoped.auditLog.updateMany({ data: { actor: 'x' } })).rejects.toThrow(
      /append-only/,
    );
    await expect(scoped.auditLog.delete({ where: { id: row.id } })).rejects.toThrow(/append-only/);
    await expect(scoped.auditLog.deleteMany({})).rejects.toThrow(/append-only/);
    expect(await scoped.auditLog.count()).toBe(1);
  });
});

describe('change journal (unsafe methods)', () => {
  it('records successful POST/PATCH/DELETE with who, entity, id, ip and no body', async () => {
    const a = await make();
    const c = await signIn(a, L.editor);
    expect((await call(a, 'POST', '/api/_t/items', c, { name: 'SECRET-BODY' })).statusCode).toBe(
      201,
    );
    expect(
      (await call(a, 'PATCH', '/api/_t/items/abc', c, { name: 'SECRET-BODY' })).statusCode,
    ).toBe(200);
    expect((await call(a, 'DELETE', '/api/_t/items/abc', c)).statusCode).toBe(204);
    await settle();
    const list = await rows(ids.org, { entity: '_t' });
    expect(list.map((r) => [r.action, r.entityId])).toEqual([
      ['create', null],
      ['update', 'abc'],
      ['delete', 'abc'],
    ]);
    const r = list[1]!;
    expect(r).toMatchObject({ userId: ids.editor, actor: L.editor, entity: '_t' });
    expect(r.ip).toBeTruthy();
    expect(r.details).toEqual({ method: 'PATCH', route: '/api/_t/items/:id', status: 200 });
    expect(JSON.stringify(list)).not.toContain('SECRET-BODY');
  });

  it('records PUT, 204 on a non-DELETE and nested resources (handler sets entityId)', async () => {
    const a = await make();
    const c = await signIn(a, L.editor);
    expect((await call(a, 'PUT', '/api/_t/items/p1', c)).statusCode).toBe(200);
    expect((await call(a, 'POST', '/api/_t/empty', c)).statusCode).toBe(204);
    expect((await call(a, 'POST', '/api/_t/floors/f1/rooms', c)).statusCode).toBe(200);
    expect((await call(a, 'POST', '/api/_t/floors/f2/plain', c)).statusCode).toBe(200);
    await settle();
    const list = await rows(ids.org, { entity: '_t' });
    expect(list.map((r) => [r.action, r.entityId])).toEqual([
      ['update', 'p1'],
      ['create', null],
      ['create', 'f1'],
      ['create', null], // no `id` param and no handler override: entityId stays empty
    ]);
  });

  it('does not record GET', async () => {
    const a = await make();
    const c = await signIn(a, L.editor);
    expect((await call(a, 'GET', '/api/_t/items', c)).statusCode).toBe(200);
    await settle();
    expect(await rows(ids.org, { entity: '_t' })).toHaveLength(0);
  });

  it('does not record 4xx/5xx or rejected (401/403) changes', async () => {
    const a = await make();
    const c = await signIn(a, L.editor);
    const v = await signIn(a, L.viewer);
    expect((await call(a, 'POST', '/api/_t/bad', c)).statusCode).toBe(400);
    expect((await call(a, 'POST', '/api/_t/boom', c)).statusCode).toBe(500);
    expect((await call(a, 'POST', '/api/_t/items', v)).statusCode).toBe(403);
    expect((await call(a, 'POST', '/api/_t/items')).statusCode).toBe(401);
    await settle();
    expect(await rows(ids.org, { NOT: { action: { startsWith: 'login' } } })).toHaveLength(0);
  });

  it('lets a route set entity/action/details; secrets in details are redacted', async () => {
    const a = await make();
    const c = await signIn(a, L.admin);
    expect((await call(a, 'POST', '/api/_t/custom', c, { password: 'zzz' })).statusCode).toBe(200);
    await settle();
    const [r] = await rows(ids.org, { entity: 'settings' });
    expect(r).toMatchObject({ action: 'update', entityId: 'x1', actor: L.admin });
    expect(r!.details).toEqual({
      method: 'POST',
      route: '/api/_t/custom',
      status: 200,
      section: 'alerts',
      password: '[redacted]',
      nested: { token: '[redacted]', ok: 1 },
    });
  });

  it('a failing journal write does not break the response', async () => {
    const real = await make();
    const c = await signIn(real, L.editor);
    await real.close();
    const broken = new Proxy(db, {
      get(target, prop, recv) {
        if (prop !== '$extends') return Reflect.get(target, prop, recv);
        return (...args: unknown[]) => {
          const scoped = (target.$extends as unknown as (...a: unknown[]) => PrismaClient)(...args);
          return new Proxy(scoped, {
            get(t, p, r) {
              if (p === 'auditLog') {
                return {
                  create: async () => {
                    throw new Error('journal down');
                  },
                };
              }
              return Reflect.get(t, p, r);
            },
          });
        };
      },
    }) as PrismaClient;
    const a = await make({ db: broken });
    const res = await call(a, 'POST', '/api/_t/items', c);
    expect(res.statusCode).toBe(201);
    expect(res.json()).toEqual({ ok: true });
    await settle();
  });
});

describe('auth events', () => {
  it('records login, failed login (known user) and logout', async () => {
    const a = await make();
    await failLogin(a, L.editor);
    const c = await signIn(a, L.editor);
    expect((await call(a, 'POST', '/api/auth/logout', c)).statusCode).toBe(204);
    await settle();
    const list = await rows();
    expect(list.map((r) => r.action)).toEqual(['login_failed', 'login', 'logout']);
    expect(list[0]).toMatchObject({ actor: L.editor, entity: 'session' });
    expect(list[1]).toMatchObject({ userId: ids.editor, actor: L.editor, entity: 'session' });
    expect(list[2]).toMatchObject({ userId: ids.editor });
    expect(JSON.stringify(list)).not.toContain(PASSWORD);
    expect(JSON.stringify(list)).not.toContain('medtablo_cabinet');
  });

  it('does not write unknown-login failures to the database', async () => {
    const a = await make();
    await failLogin(a, 'no-such-user-xyz');
    await settle();
    expect(await rows()).toHaveLength(0);
    expect(await rows(ids.other)).toHaveLength(0);
    expect(await db.auditLog.count({ where: { actor: { contains: 'no-such-user' } } })).toBe(0);
  });

  it('truncates a long raw login to 64 chars', () => {
    expect(truncateLogin('x'.repeat(200))).toHaveLength(64);
    expect(truncateLogin('abc')).toBe('abc');
  });

  it('writes login_locked once per lock window, not for every attempt', async () => {
    const a = await make({ auth: { maxFailedAttempts: 2, lockMs: 600 } });
    for (let i = 0; i < 6; i++) await failLogin(a, L.viewer);
    await settle();
    let list = await rows(ids.org, { actor: L.viewer });
    expect(list.map((r) => r.action)).toEqual(['login_failed', 'login_locked']);
    // After the lock expires a new lock is a new window and is recorded again.
    await new Promise((r) => setTimeout(r, 700));
    for (let i = 0; i < 4; i++) await failLogin(a, L.viewer);
    await settle();
    list = await rows(ids.org, { actor: L.viewer });
    expect(list.filter((r) => r.action === 'login_locked')).toHaveLength(2);
  });
});

describe('GET /api/audit', () => {
  const seed = async (n: number, organizationId = ids.org, action = 'update') => {
    const base = Date.now() - n * 1000;
    for (let i = 0; i < n; i++) {
      await db.auditLog.create({
        data: {
          organizationId,
          actor: 'seed',
          userId: ids.admin,
          action,
          entity: 'doctors',
          ip: '10.0.0.1',
          createdAt: new Date(base + i * 1000),
          details: { i, password: 'leak' },
        },
      });
    }
  };

  it('401 without a session, 403 for editor/viewer, 200 for admin', async () => {
    const a = await make();
    expect((await call(a, 'GET', '/api/audit')).statusCode).toBe(401);
    expect((await call(a, 'GET', '/api/audit', await signIn(a, L.editor))).statusCode).toBe(403);
    expect((await call(a, 'GET', '/api/audit', await signIn(a, L.viewer))).statusCode).toBe(403);
    const res = await call(a, 'GET', '/api/audit', await signIn(a, L.admin));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ items: expect.any(Array), nextCursor: null });
  });

  it('only returns the own organization and never secrets', async () => {
    await seed(2);
    await seed(3, ids.other);
    const a = await make();
    const c = await signIn(a, L.admin);
    const body = (await call(a, 'GET', '/api/audit?limit=100', c)).json();
    expect(body.items.every((i: { actor: string }) => i.actor !== undefined)).toBe(true);
    const seeded = body.items.filter((i: { actor: string }) => i.actor === 'seed');
    expect(seeded).toHaveLength(2);
    expect(seeded[0]).toMatchObject({ ip: '10.0.0.1', entity: 'doctors' });
    expect(JSON.stringify(body)).not.toContain('leak');
    expect(JSON.stringify(body)).not.toContain('organizationId');
    const oc = await signIn(a, L.otherAdmin);
    const ob = (await call(a, 'GET', '/api/audit?limit=100', oc)).json();
    expect(ob.items.filter((i: { actor: string }) => i.actor === 'seed')).toHaveLength(3);
  });

  it('paginates newest first with limit and cursor, limit capped at 100', async () => {
    await seed(5);
    const a = await make();
    const c = await signIn(a, L.admin);
    await db.auditLog.deleteMany({ where: { organizationId: ids.org, action: { not: 'update' } } });
    const p1 = (await call(a, 'GET', '/api/audit?limit=2', c)).json();
    expect(p1.items).toHaveLength(2);
    expect(p1.nextCursor).toBeTruthy();
    const p2 = (await call(a, 'GET', `/api/audit?limit=2&cursor=${p1.nextCursor}`, c)).json();
    const p3 = (await call(a, 'GET', `/api/audit?limit=2&cursor=${p2.nextCursor}`, c)).json();
    const seen = [...p1.items, ...p2.items, ...p3.items].map((i: { id: string }) => i.id);
    expect(new Set(seen).size).toBe(seen.length);
    expect(p3.items).toHaveLength(1);
    expect(p3.nextCursor).toBeNull();
    const times = [...p1.items, ...p2.items, ...p3.items].map(
      (i: { createdAt: string }) => i.createdAt,
    );
    expect([...times].sort().reverse()).toEqual(times);
    expect((await call(a, 'GET', '/api/audit?limit=101', c)).statusCode).toBe(400);
    expect((await call(a, 'GET', '/api/audit?limit=0', c)).statusCode).toBe(400);
  });

  it('never shows platform or partner rows, not even by filter or cursor (ADR 0017)', async () => {
    const hidden = { organizationId: ids.org, userId: 'staff-1', ip: '198.51.100.7' };
    for (const actorType of ['platform', 'partner'] as const) {
      await db.auditLog.create({
        data: { ...hidden, actorType, actor: `staff-${actorType}`, action: 'grant' },
      });
    }
    await db.auditLog.create({
      data: { organizationId: ids.org, actorType: 'system', actor: 'system', action: 'alert_end' },
    });
    const a = await make();
    const c = await signIn(a, L.admin);
    const get = async (qs: string) => (await call(a, 'GET', `/api/audit?${qs}`, c)).json();
    const all = await get('limit=100');
    expect(JSON.stringify(all)).not.toContain('staff-');
    expect(JSON.stringify(all)).not.toContain('198.51.100.7');
    expect(all.items.map((i: { action: string }) => i.action).sort()).toEqual([
      'alert_end',
      'login',
    ]);
    expect((await get('action=grant')).items).toEqual([]);
    expect((await get('userId=staff-1')).items).toEqual([]);
    const row = await db.auditLog.findFirstOrThrow({ where: { actor: 'staff-partner' } });
    expect((await call(a, 'GET', `/api/audit?cursor=${row.id}`, c)).statusCode).toBe(400);
    // The test's own cleanup cannot delete platform rows.
    await purgeAuditLog(db, [ids.org]);
  });

  it('writes sign-ins and changes as actorType client', async () => {
    const a = await make();
    await signIn(a, L.admin);
    await settle();
    expect((await rows(ids.org)).map((r) => r.actorType)).toEqual(['client']);
  });

  it('rejects a cursor from another organization or unknown with 400', async () => {
    await seed(1, ids.other);
    const foreign = await db.auditLog.findFirstOrThrow({ where: { organizationId: ids.other } });
    const a = await make();
    const c = await signIn(a, L.admin);
    expect((await call(a, 'GET', `/api/audit?cursor=${foreign.id}`, c)).statusCode).toBe(400);
    expect((await call(a, 'GET', '/api/audit?cursor=nope', c)).statusCode).toBe(400);
  });

  it('filters by userId, action, from and to; validates the query', async () => {
    await seed(2, ids.org, 'update');
    await seed(1, ids.org, 'delete');
    const a = await make();
    const c = await signIn(a, L.admin);
    const get = async (qs: string) => (await call(a, 'GET', `/api/audit?${qs}`, c)).json();
    expect((await get('action=delete')).items).toHaveLength(1);
    expect((await get(`action=update&userId=${ids.admin}`)).items).toHaveLength(2);
    expect((await get('userId=nobody')).items).toHaveLength(0);
    const future = encodeURIComponent(new Date(Date.now() + 3_600_000).toISOString());
    expect((await get(`from=${future}`)).items).toHaveLength(0);
    expect((await get(`to=${future}&action=delete`)).items).toHaveLength(1);
    expect((await call(a, 'GET', '/api/audit?from=not-a-date', c)).statusCode).toBe(400);
  });
});
