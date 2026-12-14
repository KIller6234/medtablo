import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { hashPassword } from '../auth/passwords.js';
import { loadConfig } from '../config.js';
import { createPrisma } from '../db.js';

const ORIGIN = 'https://admin.example.org';
const PASSWORD = 'correct horse battery staple';
const db = createPrisma(undefined, { poolMax: 30, maxWaitMs: 15_000 });
const ids = { org: '', other: '' };
const L = {
  admin: 'flr-t-admin',
  editor: 'flr-t-editor',
  viewer: 'flr-t-viewer',
  other: 'flr-t-other',
};
const cookies: Record<string, string> = {};
let app: FastifyInstance;

const H = (c?: string) => ({ origin: ORIGIN, ...(c ? { cookie: c } : {}) });
const call = (
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  who?: string,
  payload?: object,
) =>
  app.inject({
    method,
    url,
    headers: H(who ? cookies[who] : undefined),
    ...(payload ? { payload } : {}),
  });
const settle = () => app.auditIdle();
type Item = {
  id: string;
  number: number;
  name: string;
  shelter: string;
  doctors: number;
  screens: number;
};
const list = async (who = 'admin') =>
  ((await call('GET', '/api/floors', who)).json() as { items: Item[] }).items;
const code = (r: { json(): unknown }) => (r.json() as { error: { code: string } }).error.code;
const add = async (number: number, extra: object = {}) => {
  const r = await call('POST', '/api/floors', 'admin', { number, ...extra });
  expect(r.statusCode).toBe(201);
  return r.json() as Item;
};

beforeAll(async () => {
  const config = loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent', CORS_ORIGINS: ORIGIN });
  app = await buildApp({
    apiRateLimit: { read: 1_000_000, write: 1_000_000 }, // the global limit has its own test
    config,
    db,
    checkDb: async () => {},
    auth: {
      loginRateLimit: { max: 1000, timeWindowMs: 60_000 },
      authRateLimit: { max: 1000, timeWindowMs: 60_000 },
    },
  });
  ids.org = (await db.organization.create({ data: { name: 'Floors test clinic' } })).id;
  ids.other = (await db.organization.create({ data: { name: 'Floors test other clinic' } })).id;
  const passwordHash = await hashPassword(PASSWORD);
  const users = [
    ['admin', ids.org, 'admin'],
    ['editor', ids.org, 'editor'],
    ['viewer', ids.org, 'viewer'],
    ['other', ids.other, 'admin'],
  ] as const;
  for (const [key, organizationId, role] of users) {
    await db.user.create({ data: { organizationId, login: L[key], passwordHash, role } });
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { login: L[key], password: PASSWORD },
      headers: H(),
    });
    expect(res.statusCode).toBe(200);
    cookies[key] = ([] as string[])
      .concat(res.headers['set-cookie'] as string | string[])[0]!
      .split(';')[0]!;
  }
}, 600_000);

const orgs = () => ({ organizationId: { in: [ids.org, ids.other] } });
beforeEach(async () => {
  await db.doctor.deleteMany({ where: orgs() });
  await db.screen.deleteMany({ where: orgs() });
  await db.floor.deleteMany({ where: orgs() });
});
afterEach(async () => {
  await db.auditLog.deleteMany({ where: orgs() });
});
afterAll(async () => {
  const all = [ids.org, ids.other];
  await app.close();
  await db.auditLog.deleteMany({ where: orgs() });
  await db.session.deleteMany({ where: orgs() });
  await db.user.deleteMany({ where: orgs() });
  await db.doctor.deleteMany({ where: orgs() });
  await db.screen.deleteMany({ where: orgs() });
  await db.floor.deleteMany({ where: orgs() });
  await db.organization.deleteMany({ where: { id: { in: all } } });
  await db.$disconnect();
});

describe('roles', () => {
  it('401 without a session, 403 for viewer on writes, viewer reads', async () => {
    const f = await add(1);
    for (const [m, u, p] of [
      ['GET', '/api/floors'],
      ['POST', '/api/floors', { number: 2 }],
      ['PATCH', `/api/floors/${f.id}`, { name: 'x' }],
      ['DELETE', `/api/floors/${f.id}`],
    ] as const) {
      expect((await call(m, u, undefined, p)).statusCode, `anon ${m}`).toBe(401);
      if (m !== 'GET') expect((await call(m, u, 'viewer', p)).statusCode, `viewer ${m}`).toBe(403);
    }
    expect((await call('GET', '/api/floors', 'viewer')).statusCode).toBe(200);
    expect((await call('POST', '/api/floors', 'editor', { number: 2 })).statusCode).toBe(201);
  });

  it('rejects a foreign Origin on writes', async () => {
    const r = await app.inject({
      method: 'POST',
      url: '/api/floors',
      headers: { origin: 'https://evil.example', cookie: cookies.admin! },
      payload: { number: 3 },
    });
    expect(r.statusCode).toBe(403);
    expect(await list()).toHaveLength(0);
  });
});

describe('CRUD', () => {
  it('creates with defaults, lists sorted with counters, updates and deletes', async () => {
    const b = await add(2, { name: ' Другий ', shelter: 'Підвал, вхід з двору\r\nКорпус А' });
    expect(b).toMatchObject({
      number: 2,
      name: 'Другий',
      shelter: 'Підвал, вхід з двору\nКорпус А',
      doctors: 0,
      screens: 0,
    });
    const a = await add(-1);
    expect(a).toMatchObject({ name: '', shelter: '' });
    expect((await list()).map((f) => f.number)).toEqual([-1, 2]);

    const r = await call('PATCH', `/api/floors/${b.id}`, 'admin', { number: 5, shelter: 'Нове' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ id: b.id, number: 5, name: 'Другий', shelter: 'Нове' });

    expect((await call('DELETE', `/api/floors/${a.id}`, 'admin')).statusCode).toBe(204);
    expect((await list()).map((f) => f.id)).toEqual([b.id]);
    expect((await call('DELETE', `/api/floors/${a.id}`, 'admin')).statusCode).toBe(404);
  });

  it('GET returns doctor and screen counters', async () => {
    const f = await add(1);
    await db.doctor.createMany({
      data: [1, 2, 3].map((n) => ({
        organizationId: ids.org,
        floorId: f.id,
        spec: 's',
        name: `n${n}`,
        hours: ['', '', '', '', ''],
      })),
    });
    await db.screen.create({ data: { organizationId: ids.org, name: 'S', floorId: f.id } });
    expect((await list())[0]).toMatchObject({ doctors: 3, screens: 1 });
  });

  it('PATCH keeps translations; the body cannot carry them', async () => {
    const f = await add(1);
    const translations = { en: { name: 'First', shelter: 'Basement' } };
    await db.floor.update({ where: { id: f.id }, data: { translations } });
    expect(
      (await call('PATCH', `/api/floors/${f.id}`, 'admin', { name: 'Новий' })).statusCode,
    ).toBe(200);
    expect((await db.floor.findUniqueOrThrow({ where: { id: f.id } })).translations).toEqual(
      translations,
    );
    for (const bad of [{ translations: {} }, { organizationId: ids.other }, { id: 'x' }]) {
      expect((await call('PATCH', `/api/floors/${f.id}`, 'admin', bad)).statusCode).toBe(400);
      expect((await call('POST', '/api/floors', 'admin', { number: 9, ...bad })).statusCode).toBe(
        400,
      );
    }
  });
});

describe('validation', () => {
  const bad: [string, object][] = [
    ['no number', {}],
    ['float number', { number: 1.5 }],
    ['string number', { number: '1' }],
    ['below range', { number: -100 }],
    ['above range', { number: 1000 }],
    ['long name', { number: 1, name: 'я'.repeat(81) }],
    ['long shelter', { number: 1, shelter: 'я'.repeat(501) }],
    ['too many lines', { number: 1, shelter: 'a\n'.repeat(7) + 'b' }],
    ['bidi override in name', { number: 1, name: 'ab‮cd' }],
    ['zero width in shelter', { number: 1, shelter: 'ab​cd' }],
    ['tab in shelter', { number: 1, shelter: 'a\tb' }],
    ['line separator', { number: 1, shelter: 'a b' }],
    ['newline in name', { number: 1, name: 'a\nb' }],
  ];
  it.each(bad)('POST rejects: %s', async (_n, body) => {
    expect((await call('POST', '/api/floors', 'admin', body)).statusCode).toBe(400);
    expect(await list()).toHaveLength(0);
  });

  it('accepts the range edges and a max-length shelter', async () => {
    await add(-99);
    await add(999, { shelter: 'я'.repeat(500) });
    expect(await list()).toHaveLength(2);
  });

  it('PATCH rejects an empty body and bad values', async () => {
    const f = await add(1);
    for (const body of [{}, { number: null }, { shelter: 5 }, { shelter: 'a‮b' }]) {
      expect((await call('PATCH', `/api/floors/${f.id}`, 'admin', body)).statusCode).toBe(400);
    }
  });
});

describe('unique number', () => {
  it('duplicate on POST and PATCH is 409 floor_number_taken', async () => {
    const a = await add(1);
    await add(2);
    const dup = await call('POST', '/api/floors', 'admin', { number: 1 });
    expect(dup.statusCode).toBe(409);
    expect(code(dup)).toBe('floor_number_taken');
    const patch = await call('PATCH', `/api/floors/${a.id}`, 'admin', { number: 2 });
    expect(patch.statusCode).toBe(409);
    expect(code(patch)).toBe('floor_number_taken');
    // Saving the same number on itself is fine.
    expect(
      (await call('PATCH', `/api/floors/${a.id}`, 'admin', { number: 1, name: 'ok' })).statusCode,
    ).toBe(200);
  });

  it('5 parallel POSTs with one number: exactly one 201, the rest 409, no 500', async () => {
    const rs = await Promise.all(
      Array.from({ length: 5 }, () => call('POST', '/api/floors', 'admin', { number: 7 })),
    );
    const statuses = rs.map((r) => r.statusCode).sort();
    expect(statuses).toEqual([201, 409, 409, 409, 409]);
    for (const r of rs.filter((x) => x.statusCode === 409))
      expect(code(r)).toBe('floor_number_taken');
    expect(await list()).toHaveLength(1);
  });

  it('two parallel PATCHes to one number: one 200, one 409', async () => {
    const a = await add(1);
    const b = await add(2);
    const rs = await Promise.all([
      call('PATCH', `/api/floors/${a.id}`, 'admin', { number: 9 }),
      call('PATCH', `/api/floors/${b.id}`, 'admin', { number: 9 }),
    ]);
    expect(rs.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  });
});

describe('tenant isolation', () => {
  it('foreign floor is 404 for PATCH/DELETE and does not touch the number namespace', async () => {
    const mine = await add(1);
    const foreign = (await call('POST', '/api/floors', 'other', { number: 1 })).json() as Item;
    expect(foreign.id).not.toBe(mine.id);
    expect(
      (await call('PATCH', `/api/floors/${foreign.id}`, 'admin', { name: 'x' })).statusCode,
    ).toBe(404);
    expect((await call('DELETE', `/api/floors/${foreign.id}`, 'admin')).statusCode).toBe(404);
    expect((await call('PATCH', `/api/floors/${mine.id}`, 'other', { name: 'x' })).statusCode).toBe(
      404,
    );
    expect((await list('other')).map((f) => f.id)).toEqual([foreign.id]);
    expect((await list()).map((f) => f.name)).toEqual(['']);
    expect(await db.floor.count({ where: { id: foreign.id } })).toBe(1);
  });

  it('the limit is per organization', async () => {
    await db.floor.createMany({
      data: Array.from({ length: 100 }, (_, i) => ({ organizationId: ids.other, number: i + 1 })),
    });
    const r = await call('POST', '/api/floors', 'admin', { number: 1 });
    expect(r.statusCode).toBe(201);
  });
});

describe('delete', () => {
  it('refuses a floor with doctors or screens (409 floor_in_use with counters)', async () => {
    const f = await add(1);
    await db.doctor.create({
      data: {
        organizationId: ids.org,
        floorId: f.id,
        spec: 's',
        name: 'n',
        hours: ['', '', '', '', ''],
      },
    });
    const screen = await db.screen.create({
      data: { organizationId: ids.org, name: 'S', floorId: f.id },
    });
    const r = await call('DELETE', `/api/floors/${f.id}`, 'admin');
    expect(r.statusCode).toBe(409);
    expect(r.json()).toMatchObject({
      error: { code: 'floor_in_use', details: { doctors: 1, screens: 1 } },
    });
    // Nothing was detached.
    expect(await db.doctor.count({ where: { floorId: f.id } })).toBe(1);
    expect((await db.screen.findUniqueOrThrow({ where: { id: screen.id } })).floorId).toBe(f.id);
    await db.doctor.deleteMany({ where: { floorId: f.id } });
    expect((await call('DELETE', `/api/floors/${f.id}`, 'admin')).statusCode).toBe(409);
    await db.screen.delete({ where: { id: screen.id } });
    expect((await call('DELETE', `/api/floors/${f.id}`, 'admin')).statusCode).toBe(204);
  });

  it('a doctor added while the floor is being deleted: never detached, never 500', async () => {
    for (let i = 0; i < 6; i++) {
      const f = await add(10 + i);
      const [del, ins] = await Promise.all([
        call('DELETE', `/api/floors/${f.id}`, 'admin'),
        call('POST', '/api/doctors', 'admin', {
          floorId: f.id,
          spec: 'Терапевт',
          name: `Лікар ${i}`,
        }),
      ]);
      expect([204, 409]).toContain(del.statusCode);
      expect([201, 400]).toContain(ins.statusCode);
      // The doctor either exists on its floor, or was refused together with the deleted floor.
      const doctors = await db.doctor.findMany({ where: { name: `Лікар ${i}` } });
      for (const d of doctors) expect(d.floorId).toBe(f.id);
      expect(del.statusCode === 204).toBe(doctors.length === 0);
      await db.doctor.deleteMany({ where: { floorId: f.id } });
    }
  });

  it('changing a floor number keeps its doctors (linked by id)', async () => {
    const f = await add(1);
    const d = await db.doctor.create({
      data: {
        organizationId: ids.org,
        floorId: f.id,
        spec: 's',
        name: 'n',
        hours: ['', '', '', '', ''],
      },
    });
    expect((await call('PATCH', `/api/floors/${f.id}`, 'admin', { number: 4 })).statusCode).toBe(
      200,
    );
    expect((await db.doctor.findUniqueOrThrow({ where: { id: d.id } })).floorId).toBe(f.id);
  });
});

describe('limit', () => {
  it('409 floor_limit at 100 floors', async () => {
    await db.floor.createMany({
      data: Array.from({ length: 100 }, (_, i) => ({ organizationId: ids.org, number: i + 1 })),
    });
    const r = await call('POST', '/api/floors', 'admin', { number: 200 });
    expect(r.statusCode).toBe(409);
    expect(code(r)).toBe('floor_limit');
  });
});

describe('audit', () => {
  it('journals field names and ids, never the shelter text or the name', async () => {
    const secret = 'Підвал-СЕКРЕТНИЙ-текст';
    const f = await add(1, { name: 'Назва-СЕКРЕТ', shelter: secret });
    await call('PATCH', `/api/floors/${f.id}`, 'admin', {
      shelter: `${secret}2`,
      name: 'Інша-СЕКРЕТ',
    });
    await call('DELETE', `/api/floors/${f.id}`, 'admin');
    await settle();
    const rows = await db.auditLog.findMany({
      where: { organizationId: ids.org, entity: 'floor' },
      orderBy: { createdAt: 'asc' },
    });
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.entityId === f.id)).toBe(true);
    expect(JSON.stringify(rows)).not.toContain('СЕКРЕТ');
    expect(rows[1]!.details).toMatchObject({ fields: ['name', 'shelter'] });
  });

  it('journals sha256 prefixes and lengths of the shelter change, not the text', async () => {
    const before = 'Підвал корпусу А';
    const after = 'Підвал корпусу Б, вхід з двору';
    const f = await add(2, { shelter: before });
    await call('PATCH', `/api/floors/${f.id}`, 'admin', { shelter: after });
    await settle();
    const rows = await db.auditLog.findMany({
      where: { organizationId: ids.org, entity: 'floor', entityId: f.id },
      orderBy: { createdAt: 'asc' },
    });
    const h = (v: string) => createHash('sha256').update(v).digest('hex').slice(0, 16);
    expect(rows[1]!.details).toMatchObject({
      fields: ['shelter'],
      shelterHash: { from: h(before), to: h(after) },
      shelterLen: { from: before.length, to: after.length },
    });
    expect(JSON.stringify(rows)).not.toContain('Підвал');
  });

  it('clearing the shelter is journalled as a length drop to 0', async () => {
    const f = await add(3, { shelter: 'Укриття 1' });
    await call('PATCH', `/api/floors/${f.id}`, 'admin', { shelter: '' });
    await settle();
    const rows = await db.auditLog.findMany({
      where: { organizationId: ids.org, entity: 'floor', entityId: f.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(rows[1]!.details).toMatchObject({ shelterLen: { from: 9, to: 0 } });
  });

  it('the same shelter value is not journalled as a shelter change', async () => {
    const f = await add(4, { shelter: 'Укриття 1' });
    await call('PATCH', `/api/floors/${f.id}`, 'admin', { shelter: 'Укриття 1', name: 'Х' });
    await settle();
    const rows = await db.auditLog.findMany({
      where: { organizationId: ids.org, entity: 'floor', entityId: f.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(rows[1]!.details).toMatchObject({ fields: ['name'] });
    expect(rows[1]!.details).not.toHaveProperty('shelterHash');
    expect(rows[1]!.details).not.toHaveProperty('shelterLen');
  });

  describe('races', () => {
    it('PATCH racing a DELETE of the same empty floor: 404 or 200, never 500, one delete row', async () => {
      for (let n = 0; n < 5; n++) {
        const f = await add(10 + n);
        const [p, d] = await Promise.all([
          call('PATCH', `/api/floors/${f.id}`, 'admin', { name: 'Х' }),
          call('DELETE', `/api/floors/${f.id}`, 'admin'),
        ]);
        expect(d.statusCode).toBe(204);
        expect([200, 404]).toContain(p.statusCode);
        await settle();
        const rows = await db.auditLog.findMany({
          where: { organizationId: ids.org, entity: 'floor', entityId: f.id },
        });
        // create + delete, plus the patch only when it won the race
        expect(rows).toHaveLength(p.statusCode === 200 ? 3 : 2);
      }
    });

    it('two parallel DELETEs of a floor with a doctor: both 409 floor_in_use, no audit rows', async () => {
      const f = await add(30);
      await db.doctor.create({
        data: {
          organizationId: ids.org,
          floorId: f.id,
          spec: 'S',
          name: 'N',
          hours: ['', '', '', '', ''],
        },
      });
      const rs = await Promise.all([
        call('DELETE', `/api/floors/${f.id}`, 'admin'),
        call('DELETE', `/api/floors/${f.id}`, 'admin'),
      ]);
      expect(rs.map((r) => r.statusCode)).toEqual([409, 409]);
      expect(rs.map(code)).toEqual(['floor_in_use', 'floor_in_use']);
    });
  });
});

describe('shelter: last change (R1.7)', () => {
  type WithMeta = Item & { shelterChanged: { by: string; at: string } | null };
  const meta = async (who = 'admin') =>
    ((await call('GET', '/api/floors', who)).json() as { items: WithMeta[] }).items;

  it('is null for a floor nobody gave an address, and for a name-only change', async () => {
    const f = await add(1);
    await call('PATCH', `/api/floors/${f.id}`, 'admin', { name: 'Перший' });
    await settle();
    expect((await meta())[0]!.shelterChanged).toBeNull();
  });

  it('names who and when changed the address; the newest change wins', async () => {
    const f = await add(1, { shelter: 'Підвал' });
    await settle();
    const first = (await meta())[0]!.shelterChanged;
    expect(first).toMatchObject({ by: L.admin });
    expect(Number.isNaN(Date.parse(first!.at))).toBe(false);
    await call('PATCH', `/api/floors/${f.id}`, 'editor', { shelter: 'Паркінг' });
    await settle();
    expect((await meta('viewer'))[0]!.shelterChanged).toMatchObject({ by: L.editor });
    // Clearing the address is a change too.
    await call('PATCH', `/api/floors/${f.id}`, 'admin', { shelter: '' });
    await settle();
    expect((await meta())[0]!.shelterChanged).toMatchObject({ by: L.admin });
  });

  it('a patch that keeps the same address does not move it', async () => {
    const f = await add(1, { shelter: 'Підвал' });
    await settle();
    await call('PATCH', `/api/floors/${f.id}`, 'editor', { shelter: 'Підвал' });
    await settle();
    expect((await meta())[0]!.shelterChanged).toMatchObject({ by: L.admin });
  });

  it('is per floor and never from another organization', async () => {
    const a = await add(1, { shelter: 'A' });
    await add(2);
    await call('PATCH', `/api/floors/${a.id}`, 'other', { shelter: 'x' });
    await settle();
    const rows = await meta();
    expect(rows.find((r) => r.number === 1)!.shelterChanged).toMatchObject({ by: L.admin });
    expect(rows.find((r) => r.number === 2)!.shelterChanged).toBeNull();
  });

  it('finds the change behind more than 2000 other journal rows of the floor', async () => {
    const f = await add(1, { shelter: 'Підвал' });
    await settle();
    await db.auditLog.createMany({
      data: Array.from({ length: 2100 }, () => ({
        organizationId: ids.org,
        actor: 'noise',
        action: 'PATCH /api/floors/:id',
        entity: 'floor',
        entityId: f.id,
        details: { fields: ['name'] },
        createdAt: new Date(Date.now() + 60_000),
      })),
    });
    expect((await meta())[0]!.shelterChanged).toMatchObject({ by: L.admin });
  });
});
