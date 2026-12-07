// Extra edge cases for task 2.3 (test-engineer): homonyms, concurrency, limits, deleteMissing.
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { hashPassword } from '../auth/passwords.js';
import { loadConfig } from '../config.js';
import { createPrisma } from '../db.js';
import { toCommitError } from './import-routes.js';

const ORIGIN = 'https://admin.example.org';
const PASSWORD = 'correct horse battery staple';
// Roomy pool and a long maxWait: parallel-write tests must not hit P2028/P2024 (503) from the
// test harness itself under machine load.
const db = createPrisma(undefined, { poolMax: 30, maxWaitMs: 15_000 });
const ids = { org: '', empty: '', f1: '', f2: '' };
const L = { admin: 'impg-admin', editor: 'impg-editor', empty: 'impg-empty' };
const cookies: Record<string, string> = {};
const config = loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent', CORS_ORIGINS: ORIGIN });
const limits = {
  loginRateLimit: { max: 1000, timeWindowMs: 60_000 },
  authRateLimit: { max: 1000, timeWindowMs: 60_000 },
};
let app: FastifyInstance;

const post = (url: string, who: string, payload: unknown) =>
  app.inject({
    method: 'POST',
    url,
    headers: { origin: ORIGIN, cookie: cookies[who]! },
    payload: payload as object,
  });
const preview = (rows: unknown[], extra: object = {}, who = 'admin') =>
  post('/api/doctors/import/preview', who, { rows, ...extra });
const commit = (rows: unknown[], token: string, extra: object = {}, who = 'admin') =>
  post('/api/doctors/import', who, { rows, previewToken: token, ...extra });

const R = (row: number, over: Record<string, unknown> = {}) => ({
  row,
  spec: 'Терапевт',
  name: `Лікар ${row}`,
  cabinet: '1',
  floor: null,
  hours: ['', '', '', '', ''],
  note: '',
  isOff: null,
  ...over,
});
const seed = (over: Record<string, unknown> = {}) =>
  db.doctor.create({
    data: {
      organizationId: ids.org,
      floorId: ids.f1,
      spec: 'Терапевт',
      name: 'Тестов Тест',
      cabinet: '1',
      hours: ['', '', '', '', ''],
      ...over,
    } as never,
  });
const names = async () =>
  (
    await db.doctor.findMany({
      where: { organizationId: ids.org },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    })
  ).map((d) => d.name);
const bulk = (n: number) =>
  db.doctor.createMany({
    data: Array.from({ length: n }, (_v, i) => ({
      organizationId: ids.org,
      floorId: ids.f1,
      spec: 'С',
      name: `Л ${i}`,
      hours: ['', '', '', '', ''],
      sortOrder: i,
    })),
  });

beforeAll(async () => {
  app = await buildApp({
    apiRateLimit: { read: 1_000_000, write: 1_000_000 }, // the global limit has its own test
    config,
    db,
    checkDb: async () => {},
    auth: limits,
    importRateLimit: { max: 1000, windowMs: 60_000 },
  });
  const org = await db.organization.create({ data: { name: 'Import gaps clinic' } });
  const empty = await db.organization.create({ data: { name: 'Import gaps no floors' } });
  ids.org = org.id;
  ids.empty = empty.id;
  ids.f1 = (await db.floor.create({ data: { organizationId: org.id, number: 1, name: 'П1' } })).id;
  ids.f2 = (await db.floor.create({ data: { organizationId: org.id, number: 2, name: 'П2' } })).id;
  const passwordHash = await hashPassword(PASSWORD);
  for (const [key, organizationId, role] of [
    ['admin', org.id, 'admin'],
    ['editor', org.id, 'editor'],
    ['empty', empty.id, 'admin'],
  ] as const) {
    await db.user.create({ data: { organizationId, login: L[key], passwordHash, role } });
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { login: L[key], password: PASSWORD },
      headers: { origin: ORIGIN },
    });
    expect(res.statusCode).toBe(200);
    cookies[key] = ([] as string[])
      .concat(res.headers['set-cookie'] as string | string[])[0]!
      .split(';')[0]!;
  }
}, 600_000);

beforeEach(async () => {
  await db.doctor.deleteMany({ where: { organizationId: { in: [ids.org, ids.empty] } } });
});
afterAll(async () => {
  const all = [ids.org, ids.empty];
  await app.close();
  await db.auditLog.deleteMany({ where: { organizationId: { in: all } } });
  await db.session.deleteMany({ where: { organizationId: { in: all } } });
  await db.user.deleteMany({ where: { organizationId: { in: all } } });
  await db.doctor.deleteMany({ where: { organizationId: { in: all } } });
  await db.floor.deleteMany({ where: { organizationId: { in: all } } });
  await db.organization.deleteMany({ where: { id: { in: all } } });
  await db.$disconnect();
});

describe('homonyms', () => {
  it('same name + specialty on two floors in one file is a duplicate_row error', async () => {
    const rows = [R(2, { name: 'Колізія', floor: 1 }), R(3, { name: 'Колізія', floor: 2 })];
    const j = (await preview(rows)).json();
    expect(j.errors.map((e: { code: string }) => e.code)).toEqual(['duplicate_row']);
  });

  it('same name, different specialty on two floors: both added on their floors', async () => {
    const rows = [
      R(2, { name: 'Колізія', spec: 'Хірург', floor: 1 }),
      R(3, { name: 'Колізія', spec: 'Лор', floor: 2 }),
    ];
    const p = (await preview(rows)).json();
    expect((await commit(rows, p.previewToken)).json().add).toBe(2);
    const got = await db.doctor.findMany({ where: { name: 'Колізія' } });
    expect(got.map((d) => d.floorId).sort()).toEqual([ids.f1, ids.f2].sort());
  });

  it('existing homonyms on two floors: each row matches its own by specialty', async () => {
    await seed({ name: 'Однофамілець', spec: 'Хірург', floorId: ids.f1, cabinet: '1' });
    await seed({ name: 'Однофамілець', spec: 'Лор', floorId: ids.f2, cabinet: '2' });
    const rows = [
      R(2, { name: 'Однофамілець', spec: 'Лор', cabinet: '22' }),
      R(3, { name: 'Однофамілець', spec: 'Хірург', cabinet: '11' }),
    ];
    const p = (await preview(rows)).json();
    expect(p.summary).toMatchObject({ add: 0, update: 2 });
    await commit(rows, p.previewToken);
    const got = await db.doctor.findMany({ where: { name: 'Однофамілець' } });
    expect(got.map((d) => [d.spec, d.floorId, d.cabinet].join('|')).sort()).toEqual(
      [`Лор|${ids.f2}|22`, `Хірург|${ids.f1}|11`].sort(),
    );
  });
});

describe('deleteMissing', () => {
  it('without floors: no_floors on both routes, nothing deleted', async () => {
    const r1 = await preview([R(2)], { deleteMissing: true }, 'empty');
    expect(r1.json().error.code).toBe('no_floors');
    const r2 = await commit([R(2)], 'a'.repeat(64), { deleteMissing: true }, 'empty');
    expect(r2.json().error.code).toBe('no_floors');
  });

  it('with a file error deletes nothing', async () => {
    await seed({ name: 'Не чіпати' });
    const rows = [R(2, { name: 'Новий', floor: 9 })];
    const p = (await preview(rows, { deleteMissing: true })).json();
    expect((await commit(rows, p.previewToken, { deleteMissing: true })).statusCode).toBe(409);
    expect(await names()).toEqual(['Не чіпати']);
  });
});

describe('concurrency', () => {
  it('two admins committing the same preview at once: exactly one applies', async () => {
    const rows = [R(2, { name: 'Гонка А' }), R(3, { name: 'Гонка Б' })];
    const p = (await preview(rows)).json();
    const res = await Promise.all([
      commit(rows, p.previewToken, {}, 'admin'),
      commit(rows, p.previewToken, {}, 'editor'),
    ]);
    const codes = res.map((r) => (r.statusCode === 200 ? 'ok' : r.json().error.code));
    expect(codes.filter((c) => c === 'ok')).toHaveLength(1);
    expect(codes.filter((c) => c === 'import_stale')).toHaveLength(1);
    expect((await names()).sort()).toEqual(['Гонка А', 'Гонка Б']);
  }, 60_000);

  it('two different imports at once never leave a partial state', async () => {
    const rowsA = [R(2, { name: 'Ім А1' }), R(3, { name: 'Ім А2' })];
    const rowsB = [R(2, { name: 'Ім Б1' }), R(3, { name: 'Ім Б2' })];
    const pa = (await preview(rowsA)).json();
    const pb = (await preview(rowsB, {}, 'editor')).json();
    const res = await Promise.all([
      commit(rowsA, pa.previewToken, {}, 'admin'),
      commit(rowsB, pb.previewToken, {}, 'editor'),
    ]);
    for (const r of res) expect([200, 409]).toContain(r.statusCode);
    const n = await names();
    expect([2, 4]).toContain(n.length);
    expect(res.filter((r) => r.statusCode === 200).length).toBe(n.length / 2);
  }, 60_000);
});

describe('concurrency stress', () => {
  it('10 different imports at once: no 500, exactly one full plan in the DB', async () => {
    const N = 10;
    const plans = Array.from({ length: N }, (_v, k) => [
      R(2, { name: `Стрес ${k} а` }),
      R(3, { name: `Стрес ${k} б` }),
      R(4, { name: `Стрес ${k} в` }),
    ]);
    const previews = await Promise.all(plans.map((rows) => preview(rows)));
    const res = await Promise.all(
      plans.map((rows, k) => commit(rows, previews[k]!.json().previewToken)),
    );
    for (const r of res) {
      // 503 would mean the harness itself overloaded the pool: not an acceptable outcome here.
      expect([200, 409]).toContain(r.statusCode);
      if (r.statusCode === 409) expect(r.json().error.code).toBe('import_stale');
    }
    const ok = res.filter((r) => r.statusCode === 200).length;
    expect(ok).toBeGreaterThanOrEqual(1);
    // Each import replaces nothing (no deleteMissing) but adds 3 rows; the count equals 3 per success.
    const n = await names();
    expect(n).toHaveLength(ok * 3);
    expect(new Set(n).size).toBe(n.length);
    // Every success wrote a complete plan: both-or-none per import.
    for (let k = 0; k < N; k++) {
      const present = n.filter((x) => x.startsWith(`Стрес ${k} `)).length;
      expect([0, 3]).toContain(present);
      expect(present === 3).toBe(res[k]!.statusCode === 200);
    }
  }, 120_000);
});

describe('limit by the result', () => {
  it('1999 existing + 1 add passes, + 2 adds fails, updates do not count', async () => {
    await bulk(1999);
    expect((await preview([R(2, { name: 'Один' })])).json().summary.limitExceeded).toBe(false);
    const two = [R(2, { name: 'Один' }), R(3, { name: 'Два' })];
    expect((await preview(two)).json().summary.limitExceeded).toBe(true);
    const upd = [R(2, { name: 'Л 0', spec: 'С', cabinet: '9' })];
    expect((await preview(upd)).json().summary).toMatchObject({
      update: 1,
      limitExceeded: false,
    });
  }, 60_000);
});

describe('odd cell values that survive the client', () => {
  it('time fractions and impossible hours are row errors', async () => {
    const j = (
      await preview([
        R(2, { hours: ['0.3333', '', '', '', ''] }),
        R(3, { hours: ['25:00-26:00', '', '', '', ''] }),
      ])
    ).json();
    expect(j.errors.map((e: { row: number }) => e.row)).toEqual([2, 3]);
  });
});

/** The real shape thrown by @prisma/adapter-pg on SQLSTATE 40001 / 40P01. */
const adapterErr = (originalCode: string) =>
  Object.assign(new Error('TransactionWriteConflict'), {
    name: 'DriverAdapterError',
    cause: { originalCode, originalMessage: 'x', kind: 'TransactionWriteConflict' },
  });

describe('hardening (task 2.3 review)', () => {
  it('maps a Postgres serialization failure (P2034) to 409 import_stale, other errors pass through', () => {
    const stale = toCommitError(Object.assign(new Error('write conflict'), { code: 'P2034' }));
    expect(stale).toMatchObject({ statusCode: 409, code: 'import_stale' });
    const other = new Error('boom');
    expect(toCommitError(other)).toBe(other);
  });

  it.each([
    ['adapter 40001', adapterErr('40001')],
    ['adapter 40P01 deadlock', adapterErr('40P01')],
    ['Prisma P2034', Object.assign(new Error('x'), { code: 'P2034' })],
    [
      'P2028 closed transaction',
      Object.assign(new Error('Transaction API error: Transaction already closed: x'), {
        code: 'P2028',
      }),
    ],
    ['wrapped in cause', new Error('outer', { cause: adapterErr('40001') })],
  ])('toCommitError: %s becomes 409 import_stale', (_n, e) => {
    expect(toCommitError(e)).toMatchObject({ statusCode: 409, code: 'import_stale' });
  });

  it.each([
    ['plain error', new Error('boom')],
    ['unique violation', Object.assign(new Error('x'), { code: 'P2002' })],
    [
      'P2028 maxWait (overload)',
      Object.assign(new Error('Transaction API error: Unable to start a transaction'), {
        code: 'P2028',
      }),
    ],
    [
      'P2028 timeout (overload)',
      Object.assign(new Error('x on an expired transaction. The timeout for this transaction'), {
        code: 'P2028',
      }),
    ],
    ['null', null],
  ])('toCommitError: %s passes through unchanged', (_n, e) => {
    expect(toCommitError(e)).toBe(e);
  });

  it('an anonymous caller gets 401 for an oversized body (authentication runs before the body)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/doctors/import/preview',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      payload: JSON.stringify({ rows: [], pad: 'x'.repeat(3 * 1024 * 1024) }),
    });
    expect(res.statusCode).toBe(401);
  });

  it('isOff: false in a row is a 400 validation_error (only true or null are valid)', async () => {
    const res = await preview([R(2, { isOff: false })]);
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('validation_error');
  });

  it.each([-100, 1000])('floor %i in a request is a 400 validation_error', async (floor) => {
    const res = await preview([R(2, { floor })]);
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('validation_error');
  });

  it('bad hours: the issue never echoes the raw value', async () => {
    const res = await preview([R(2, { hours: ['\u202e8\u0000-14', '', '', '', ''] })]);
    expect(res.statusCode).toBe(200);
    const text = JSON.stringify(res.json().errors);
    expect(text).toContain('hours_invalid');
    expect(text).not.toContain('\u202e');
    expect(text).not.toContain('8-14');
  });

  it('floor_defaulted reads as two sentences', async () => {
    const res = await preview([R(2)]);
    expect(res.json().warnings[0].message).toBe(
      'Нових лікарів без поверху: 1. Їх буде додано на поверх 1',
    );
  });
});
