import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { hashPassword } from '../auth/passwords.js';
import { loadConfig } from '../config.js';
import { createPrisma } from '../db.js';

const ORIGIN = 'https://admin.example.org';
const PASSWORD = 'correct horse battery staple';
// Roomy pool and a long maxWait: parallel-write tests must not hit P2028/P2024 (503) from the
// test harness itself under machine load.
const db = createPrisma(undefined, { poolMax: 30, maxWaitMs: 15_000 });
const ids = { org: '', other: '', f1: '', f2: '', otherFloor: '' };
const L = {
  admin: 'doc-t-admin',
  editor: 'doc-t-editor',
  viewer: 'doc-t-viewer',
  other: 'doc-t-other',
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
const hours = (first = '08:00–14:00') => [first, '', '', '', ''];
const mk = (over: Record<string, unknown> = {}) => ({
  floorId: ids.f1,
  spec: 'Терапевт',
  name: 'Іваненко Іван Іванович',
  cabinet: '1',
  hours: hours(),
  ...over,
});
async function seedDoctor(over: Record<string, unknown> = {}, org = ids.org) {
  return db.doctor.create({
    data: {
      organizationId: org,
      floorId: ids.f1,
      spec: 'Терапевт',
      name: 'Тестов Тест',
      cabinet: '1',
      hours: hours(),
      ...over,
    } as never,
  });
}
type Item = { id: string; name: string; floorId: string | null; sortOrder: number };
const list = async (url = '/api/doctors', who = 'admin') =>
  (call('GET', url, who).then((r) => r.json()) as Promise<{ items: Item[] }>).then((j) => j.items);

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
  const org = await db.organization.create({ data: { name: 'Doctors test clinic' } });
  const other = await db.organization.create({ data: { name: 'Doctors test other clinic' } });
  ids.org = org.id;
  ids.other = other.id;
  ids.f1 = (
    await db.floor.create({ data: { organizationId: org.id, number: 1, name: 'Перший' } })
  ).id;
  ids.f2 = (
    await db.floor.create({ data: { organizationId: org.id, number: 2, name: 'Другий' } })
  ).id;
  ids.otherFloor = (
    await db.floor.create({ data: { organizationId: other.id, number: 1, name: 'Чужий' } })
  ).id;
  const passwordHash = await hashPassword(PASSWORD);
  const users = [
    ['admin', org.id, 'admin'],
    ['editor', org.id, 'editor'],
    ['viewer', org.id, 'viewer'],
    ['other', other.id, 'admin'],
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

beforeEach(async () => {
  await db.doctor.deleteMany({ where: { organizationId: { in: [ids.org, ids.other] } } });
});
afterEach(async () => {
  await db.auditLog.deleteMany({ where: { organizationId: { in: [ids.org, ids.other] } } });
});
afterAll(async () => {
  const all = [ids.org, ids.other];
  await app.close();
  await db.auditLog.deleteMany({ where: { organizationId: { in: all } } });
  await db.session.deleteMany({ where: { organizationId: { in: all } } });
  await db.user.deleteMany({ where: { organizationId: { in: all } } });
  await db.doctor.deleteMany({ where: { organizationId: { in: all } } });
  await db.floor.deleteMany({ where: { organizationId: { in: all } } });
  await db.organization.deleteMany({ where: { id: { in: all } } });
  await db.$disconnect();
});

describe('roles', () => {
  it('401 without a session on every route', async () => {
    const d = await seedDoctor();
    for (const [m, u, p] of [
      ['GET', '/api/doctors'],
      ['POST', '/api/doctors', mk()],
      ['PATCH', `/api/doctors/${d.id}`, { isOff: true }],
      ['DELETE', `/api/doctors/${d.id}`],
      ['POST', '/api/doctors/reorder', { floorId: ids.f1, ids: [d.id] }],
      ['GET', '/api/floors'],
    ] as const) {
      expect((await call(m, u, undefined, p)).statusCode, `${m} ${u}`).toBe(401);
    }
  });

  it('viewer reads but cannot write (403)', async () => {
    const d = await seedDoctor();
    expect((await call('GET', '/api/doctors', 'viewer')).statusCode).toBe(200);
    for (const [m, u, p] of [
      ['POST', '/api/doctors', mk()],
      ['PATCH', `/api/doctors/${d.id}`, { isOff: true }],
      ['DELETE', `/api/doctors/${d.id}`],
      ['POST', '/api/doctors/reorder', { floorId: ids.f1, ids: [d.id] }],
    ] as const) {
      expect((await call(m, u, 'viewer', p)).statusCode, `${m} ${u}`).toBe(403);
    }
    expect(await db.doctor.count({ where: { id: d.id } })).toBe(1);
  });

  it('editor can write', async () => {
    const res = await call('POST', '/api/doctors', 'editor', mk());
    expect(res.statusCode).toBe(201);
  });
});

describe('CRUD', () => {
  it('creates at the end of the floor and returns the public shape', async () => {
    const a = (await call('POST', '/api/doctors', 'admin', mk({ name: 'А А А' }))).json();
    const b = (await call('POST', '/api/doctors', 'admin', mk({ name: 'Б Б Б' }))).json();
    expect(a).toMatchObject({ spec: 'Терапевт', cabinet: '1', isOff: false, floorId: ids.f1 });
    expect(a.hours).toEqual(hours());
    expect(Object.keys(a).sort()).toEqual(
      ['cabinet', 'floorId', 'hours', 'id', 'isOff', 'name', 'note', 'sortOrder', 'spec'].sort(),
    );
    expect(b.sortOrder).toBeGreaterThan(a.sortOrder);
    const other = (await call('POST', '/api/doctors', 'admin', mk({ floorId: ids.f2 }))).json();
    expect(other.sortOrder).toBe(0); // order is per floor
  });

  it('normalises hours on write', async () => {
    const r = await call(
      'POST',
      '/api/doctors',
      'admin',
      mk({ hours: ['8:00-14:00', '', '', '', ''] }),
    );
    expect(r.json().hours[0]).toBe('08:00–14:00');
  });

  it.each([
    ['bad hours', { hours: ['25:00–26:00', '', '', '', ''] }],
    ['reversed hours', { hours: ['14:00–08:00', '', '', '', ''] }],
    ['4 days', { hours: ['', '', '', ''] }],
    ['empty name', { name: '  ' }],
    ['unknown field', { translations: { en: { name: 'x' } } }],
    ['organizationId', { organizationId: 'x' }],
    ['long note', { note: 'н'.repeat(201) }],
    ['long spec', { spec: 'н'.repeat(121) }],
    ['long name', { name: 'н'.repeat(161) }],
    ['long cabinet', { cabinet: '1'.repeat(17) }],
    ['control char in name', { name: 'Іван\u0000Іванов' }],
    ['newline in spec', { spec: 'Тера\nпевт' }],
    ['bidi override in note', { note: 'ok\u202Eevil' }],
    ['bidi isolate in cabinet', { cabinet: '1\u2066' }],
  ])('rejects %s with 400', async (_n, over) => {
    const r = await call('POST', '/api/doctors', 'admin', mk(over));
    expect(r.statusCode).toBe(400);
    expect(r.json().error.code).toBe('validation_error');
  });

  it('PATCH updates only the given fields and keeps translations', async () => {
    const tr = { en: { spec: 'Therapist', name: 'Test', note: '' } };
    const d = await seedDoctor({ translations: tr, note: 'старе' });
    const r = await call('PATCH', `/api/doctors/${d.id}`, 'editor', { isOff: true, cabinet: '12' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({
      isOff: true,
      cabinet: '12',
      note: 'старе',
      name: 'Тестов Тест',
    });
    const row = await db.doctor.findUniqueOrThrow({ where: { id: d.id } });
    expect(row.translations).toEqual(tr);
  });

  it('PATCH rejects translations, sortOrder, empty body', async () => {
    const d = await seedDoctor();
    for (const body of [{ translations: {} }, { sortOrder: 5 }, {}]) {
      expect((await call('PATCH', `/api/doctors/${d.id}`, 'admin', body)).statusCode).toBe(400);
    }
  });

  it('PATCH with invalid hours or unsafe text -> 400 and nothing is stored', async () => {
    const d = await seedDoctor();
    for (const body of [
      { hours: ['25:00–26:00', '', '', '', ''] },
      { hours: ['14:00–08:00', '', '', '', ''] },
      { hours: ['', '', ''] },
      { name: 'А\u202EБ' },
      { note: 'x'.repeat(201) },
    ]) {
      const r = await call('PATCH', `/api/doctors/${d.id}`, 'admin', body);
      expect(r.statusCode, JSON.stringify(body)).toBe(400);
    }
    const row = await db.doctor.findUniqueOrThrow({ where: { id: d.id } });
    expect(row.hours).toEqual(hours());
    expect(row.name).toBe('Тестов Тест');
  });

  it('accepts values exactly at the limits', async () => {
    const r = await call(
      'POST',
      '/api/doctors',
      'admin',
      mk({
        spec: 'я'.repeat(120),
        name: 'я'.repeat(160),
        cabinet: '1'.repeat(16),
        note: 'я'.repeat(200),
      }),
    );
    expect(r.statusCode).toBe(201);
  });

  it('limits doctors per organization -> 409 doctor_limit (other organizations are not affected)', async () => {
    await db.doctor.createMany({
      data: Array.from({ length: 2000 }, (_v, i) => ({
        organizationId: ids.org,
        floorId: ids.f1,
        spec: 'С',
        name: `Л ${i}`,
        hours: hours(),
        sortOrder: i,
      })),
    });
    const r = await call('POST', '/api/doctors', 'admin', mk());
    expect(r.statusCode).toBe(409);
    expect(r.json().error.code).toBe('doctor_limit');
    expect(await db.doctor.count({ where: { organizationId: ids.org } })).toBe(2000);
    const own = await call('POST', '/api/doctors', 'other', mk({ floorId: ids.otherFloor }));
    expect(own.statusCode).toBe(201);
    // deleting one frees a slot
    const first = await db.doctor.findFirstOrThrow({ where: { organizationId: ids.org } });
    await call('DELETE', `/api/doctors/${first.id}`, 'admin');
    expect((await call('POST', '/api/doctors', 'admin', mk())).statusCode).toBe(201);
  }, 60_000);

  it('moving to another floor puts the doctor at the end of it', async () => {
    await seedDoctor({ floorId: ids.f2, sortOrder: 4 });
    const d = await seedDoctor();
    const r = await call('PATCH', `/api/doctors/${d.id}`, 'admin', { floorId: ids.f2 });
    expect(r.json()).toMatchObject({ floorId: ids.f2, sortOrder: 5 });
  });

  it('PATCH to a missing or foreign floor -> 400 floor_not_found, not 500', async () => {
    const d = await seedDoctor();
    for (const floorId of ['no-such-floor', ids.otherFloor]) {
      const r = await call('PATCH', `/api/doctors/${d.id}`, 'admin', { floorId });
      expect(r.statusCode).toBe(400);
      expect(r.json().error.code).toBe('floor_not_found');
    }
    expect((await db.doctor.findUniqueOrThrow({ where: { id: d.id } })).floorId).toBe(ids.f1);
  });

  it('DELETE removes and 404s afterwards', async () => {
    const d = await seedDoctor();
    expect((await call('DELETE', `/api/doctors/${d.id}`, 'admin')).statusCode).toBe(204);
    expect(await db.doctor.count({ where: { id: d.id } })).toBe(0);
    expect((await call('DELETE', `/api/doctors/${d.id}`, 'admin')).statusCode).toBe(404);
    expect((await call('PATCH', `/api/doctors/${d.id}`, 'admin', { isOff: true })).statusCode).toBe(
      404,
    );
  });
});

describe('list', () => {
  beforeEach(async () => {
    await seedDoctor({
      spec: 'Дитячий кардіолог',
      name: 'Алабужева Ірина',
      cabinet: '31',
      sortOrder: 2,
    });
    await seedDoctor({ spec: 'Хірург', name: 'Калинічев Станіслав', cabinet: '4A', sortOrder: 1 });
    await seedDoctor({
      floorId: ids.f2,
      spec: 'ЕКГ',
      name: 'Волкова Тетяна',
      cabinet: '31',
      sortOrder: 0,
    });
  });

  it('sorts by sortOrder then id and returns all without a filter', async () => {
    const items = await list();
    expect(items.map((i) => i.name)).toEqual([
      'Волкова Тетяна',
      'Калинічев Станіслав',
      'Алабужева Ірина',
    ]);
  });

  it('ties are stable by id', async () => {
    await db.doctor.deleteMany({ where: { organizationId: ids.org } });
    const rows = [];
    for (let i = 0; i < 5; i++) rows.push(await seedDoctor({ name: `Т${i}`, sortOrder: 7 }));
    const items = await list();
    expect(items.map((i) => i.id)).toEqual(rows.map((r) => r.id).sort());
  });

  it('filters by floor', async () => {
    expect((await list(`/api/doctors?floorId=${ids.f2}`)).map((i) => i.name)).toEqual([
      'Волкова Тетяна',
    ]);
  });

  it('searches spec, name and cabinet case-insensitively (Cyrillic)', async () => {
    const q = async (s: string) =>
      (await list(`/api/doctors?q=${encodeURIComponent(s)}`)).map((i) => i.name);
    expect(await q('КАРДІО')).toEqual(['Алабужева Ірина']);
    expect(await q('станіс')).toEqual(['Калинічев Станіслав']);
    expect(await q('31')).toEqual(['Волкова Тетяна', 'Алабужева Ірина']);
    expect(await q('4a')).toEqual(['Калинічев Станіслав']);
    expect(await q('екг')).toEqual(['Волкова Тетяна']);
    expect(await q('нема такого')).toEqual([]);
    expect(await q('%')).toEqual([]); // not a wildcard
  });

  it('combines floor filter and search', async () => {
    expect(await list(`/api/doctors?floorId=${ids.f1}&q=31`)).toHaveLength(1);
  });

  it('an unknown or foreign floorId filter yields an empty list, not an error or leak', async () => {
    await seedDoctor({ floorId: ids.otherFloor, name: 'Чужий' }, ids.other);
    expect(await list(`/api/doctors?floorId=${ids.otherFloor}`)).toEqual([]);
  });

  it('is not cached', async () => {
    expect((await call('GET', '/api/doctors', 'viewer')).headers['cache-control']).toBe('no-store');
  });
});

describe('floorId ownership', () => {
  it('create/patch with a foreign or unknown floor -> 400 and nothing is written', async () => {
    for (const floorId of [ids.otherFloor, 'nope']) {
      const r = await call('POST', '/api/doctors', 'admin', mk({ floorId }));
      expect(r.statusCode).toBe(400);
      expect(r.json().error.code).toBe('floor_not_found');
    }
    const d = await seedDoctor();
    const r = await call('PATCH', `/api/doctors/${d.id}`, 'admin', { floorId: ids.otherFloor });
    expect(r.statusCode).toBe(400);
    expect((await db.doctor.findUniqueOrThrow({ where: { id: d.id } })).floorId).toBe(ids.f1);
    expect(await db.doctor.count({ where: { organizationId: ids.org } })).toBe(1);
  });
});

describe('tenant isolation', () => {
  it('another organization cannot read, patch, delete or reorder foreign doctors (404)', async () => {
    const mine = await seedDoctor({ name: 'Мій' });
    const foreign = await seedDoctor({ floorId: ids.otherFloor, name: 'Чужий' }, ids.other);
    expect((await list('/api/doctors', 'other')).map((i) => i.name)).toEqual(['Чужий']);
    expect((await list('/api/doctors', 'admin')).map((i) => i.name)).toEqual(['Мій']);

    expect(
      (await call('PATCH', `/api/doctors/${foreign.id}`, 'admin', { isOff: true })).statusCode,
    ).toBe(404);
    expect((await call('DELETE', `/api/doctors/${foreign.id}`, 'admin')).statusCode).toBe(404);
    const r = await call('POST', '/api/doctors/reorder', 'admin', {
      floorId: ids.f1,
      ids: [mine.id, foreign.id],
    });
    expect(r.statusCode).toBe(404);
    const row = await db.doctor.findUniqueOrThrow({ where: { id: foreign.id } });
    expect(row).toMatchObject({ isOff: false, name: 'Чужий' });
  });

  it('GET /api/floors only returns the own floors', async () => {
    const r = await call('GET', '/api/floors', 'viewer');
    expect(r.statusCode).toBe(200);
    expect(r.json().items.map((f: { number: number; name: string }) => f.name)).toEqual([
      'Перший',
      'Другий',
    ]);
    expect(Object.keys(r.json().items[0]).sort()).toEqual([
      'doctors',
      'id',
      'name',
      'number',
      'screens',
      'shelter',
      'shelterChanged',
    ]);
  });
});

describe('reorder', () => {
  it('renumbers the floor atomically and the list reflects it', async () => {
    const a = await seedDoctor({ name: 'А', sortOrder: 0 });
    const b = await seedDoctor({ name: 'Б', sortOrder: 1 });
    const c = await seedDoctor({ name: 'В', sortOrder: 2 });
    const x = await seedDoctor({ floorId: ids.f2, name: 'Х', sortOrder: 9 });
    const r = await call('POST', '/api/doctors/reorder', 'editor', {
      floorId: ids.f1,
      ids: [c.id, a.id, b.id],
    });
    expect(r.statusCode).toBe(204);
    expect((await list(`/api/doctors?floorId=${ids.f1}`)).map((i) => i.name)).toEqual([
      'В',
      'А',
      'Б',
    ]);
    expect((await db.doctor.findUniqueOrThrow({ where: { id: x.id } })).sortOrder).toBe(9);
  });

  it('viewer cannot reorder (403) and nothing changes', async () => {
    const a = await seedDoctor({ name: 'А', sortOrder: 0 });
    const b = await seedDoctor({ name: 'Б', sortOrder: 1 });
    const r = await call('POST', '/api/doctors/reorder', 'viewer', {
      floorId: ids.f1,
      ids: [b.id, a.id],
    });
    expect(r.statusCode).toBe(403);
    expect((await list()).map((i) => i.name)).toEqual(['А', 'Б']);
  });

  it('is stable: repeating the same order changes nothing', async () => {
    const a = await seedDoctor({ name: 'А' });
    const b = await seedDoctor({ name: 'Б' });
    const body = { floorId: ids.f1, ids: [b.id, a.id] };
    await call('POST', '/api/doctors/reorder', 'admin', body);
    const first = await list();
    await call('POST', '/api/doctors/reorder', 'admin', body);
    expect(await list()).toEqual(first);
  });

  it('a failing request changes nothing (unknown id -> 404, partial set -> 409, wrong floor -> 400)', async () => {
    const a = await seedDoctor({ name: 'А', sortOrder: 0 });
    const b = await seedDoctor({ name: 'Б', sortOrder: 1 });
    const x = await seedDoctor({ floorId: ids.f2, name: 'Х', sortOrder: 0 });
    const before = await db.doctor.findMany({
      orderBy: { id: 'asc' },
      where: { organizationId: ids.org },
    });
    const bad = [
      [{ floorId: ids.f1, ids: [b.id, 'nope'] }, 404],
      [{ floorId: ids.f1, ids: [b.id] }, 409],
      [{ floorId: ids.f1, ids: [b.id, a.id, x.id] }, 400],
      [{ floorId: ids.f1, ids: [b.id, b.id] }, 400],
      [{ floorId: ids.otherFloor, ids: [a.id] }, 400],
    ] as const;
    for (const [body, status] of bad) {
      expect(
        (await call('POST', '/api/doctors/reorder', 'admin', body)).statusCode,
        JSON.stringify(body),
      ).toBe(status);
    }
    const after = await db.doctor.findMany({
      orderBy: { id: 'asc' },
      where: { organizationId: ids.org },
    });
    expect(after.map((d) => d.sortOrder)).toEqual(before.map((d) => d.sortOrder));
  });
});

describe('concurrent writes never return 500', () => {
  it('5 parallel creates on one floor: all 201, no duplicates', async () => {
    const res = await Promise.all(
      Array.from({ length: 5 }, (_v, i) =>
        call('POST', '/api/doctors', 'admin', mk({ name: `Паралельний ${i}` })),
      ),
    );
    expect(res.map((r) => r.statusCode)).toEqual(Array(5).fill(201));
    expect(new Set((await list()).map((d) => d.name)).size).toBe(5);
  }, 60_000);

  it('opposite-order parallel reorders: only 200/204 or 409, final order is one of them', async () => {
    const ds = [];
    for (let i = 0; i < 6; i++) ds.push(await seedDoctor({ name: `Р${i}`, sortOrder: i }));
    const fwd = ds.map((d) => d.id);
    const rev = [...fwd].reverse();
    const res = await Promise.all(
      Array.from({ length: 8 }, (_v, i) =>
        call('POST', '/api/doctors/reorder', 'admin', {
          floorId: ids.f1,
          ids: i % 2 ? rev : fwd,
        }),
      ),
    );
    for (const r of res) expect([204, 409]).toContain(r.statusCode);
    const order = (await list()).map((d) => d.id);
    expect([fwd, rev]).toContainEqual(order);
  }, 60_000);
});

describe('audit', () => {
  const rows = async () => (
    await settle(),
    db.auditLog.findMany({ where: { organizationId: ids.org }, orderBy: { createdAt: 'asc' } })
  );

  it('records create/update/delete/reorder without names', async () => {
    const created = (
      await call('POST', '/api/doctors', 'admin', mk({ name: 'Секретов Пацієнт Іванович' }))
    ).json();
    await call('PATCH', `/api/doctors/${created.id}`, 'admin', { isOff: true, note: 'відпустка' });
    await call('POST', '/api/doctors/reorder', 'admin', { floorId: ids.f1, ids: [created.id] });
    await call('DELETE', `/api/doctors/${created.id}`, 'admin');
    const r = await rows();
    expect(r.map((x) => [x.action, x.entity, x.entityId])).toEqual([
      ['create', 'doctor', created.id],
      ['update', 'doctor', created.id],
      ['reorder', 'doctor', null],
      ['delete', 'doctor', created.id],
    ]);
    expect(r[1]!.details).toMatchObject({ fields: ['isOff', 'note'] });
    expect(r[2]!.details).toMatchObject({ count: 1 });
    const dump = JSON.stringify(r.map((x) => x.details));
    expect(dump).not.toContain('Секретов');
    expect(dump).not.toContain('відпустка');
  });

  it('does not record rejected requests', async () => {
    await call('POST', '/api/doctors', 'viewer', mk());
    await call('POST', '/api/doctors', 'admin', mk({ name: '' }));
    expect(await rows()).toHaveLength(0);
  });
});
