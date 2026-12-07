import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { hashPassword } from '../auth/passwords.js';
import { loadConfig } from '../config.js';
import { createPrisma } from '../db.js';

const ORIGIN = 'https://admin.example.org';
const PASSWORD = 'correct horse battery staple';
const db = createPrisma();
const ids = { org: '', other: '', empty: '', f1: '', f2: '', otherF1: '', otherF9: '' };
const L = {
  admin: 'imp-t-admin',
  editor: 'imp-t-editor',
  viewer: 'imp-t-viewer',
  other: 'imp-t-other',
  empty: 'imp-t-empty',
};
const cookies: Record<string, string> = {};
const config = loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent', CORS_ORIGINS: ORIGIN });
const limits = {
  loginRateLimit: { max: 1000, timeWindowMs: 60_000 },
  authRateLimit: { max: 1000, timeWindowMs: 60_000 },
};
let app: FastifyInstance;

const post = (url: string, who: string | undefined, payload: unknown, a = app, origin = ORIGIN) =>
  a.inject({
    method: 'POST',
    url,
    headers: { origin, ...(who ? { cookie: cookies[who]! } : {}) },
    payload: payload as object,
  });
const preview = (rows: unknown[], extra: object = {}, who = 'admin') =>
  post('/api/doctors/import/preview', who, { rows, ...extra });
const commit = (rows: unknown[], token: string | undefined, extra: object = {}, who = 'admin') =>
  post('/api/doctors/import', who, { rows, ...(token ? { previewToken: token } : {}), ...extra });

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
const seed = (over: Record<string, unknown> = {}, org = ids.org, floorId = ids.f1) =>
  db.doctor.create({
    data: {
      organizationId: org,
      floorId,
      spec: 'Терапевт',
      name: 'Тестов Тест',
      cabinet: '1',
      hours: ['', '', '', '', ''],
      ...over,
    } as never,
  });
const names = async (org = ids.org) =>
  (
    await db.doctor.findMany({
      where: { organizationId: org },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    })
  ).map((d) => d.name);

beforeAll(async () => {
  app = await buildApp({
    apiRateLimit: { read: 1_000_000, write: 1_000_000 }, // the global limit has its own test
    config,
    db,
    checkDb: async () => {},
    auth: limits,
    importRateLimit: { max: 1000, windowMs: 60_000 },
  });
  const mk = (name: string) => db.organization.create({ data: { name } });
  const [org, other, empty] = await Promise.all([
    mk('Import test clinic'),
    mk('Import test other'),
    mk('Import test no floors'),
  ]);
  ids.org = org.id;
  ids.other = other.id;
  ids.empty = empty.id;
  const fl = (organizationId: string, number: number, name: string) =>
    db.floor.create({ data: { organizationId, number, name } }).then((f) => f.id);
  ids.f1 = await fl(org.id, 1, 'Перший');
  ids.f2 = await fl(org.id, 2, 'Другий');
  ids.otherF1 = await fl(other.id, 1, 'Чужий 1');
  ids.otherF9 = await fl(other.id, 9, 'Чужий 9');
  const passwordHash = await hashPassword(PASSWORD);
  const users = [
    ['admin', org.id, 'admin'],
    ['editor', org.id, 'editor'],
    ['viewer', org.id, 'viewer'],
    ['other', other.id, 'admin'],
    ['empty', empty.id, 'admin'],
  ] as const;
  for (const [key, organizationId, role] of users) {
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
  await db.doctor.deleteMany({ where: { organizationId: { in: [ids.org, ids.other] } } });
});
afterEach(async () => {
  await db.auditLog.deleteMany({
    where: { organizationId: { in: [ids.org, ids.other, ids.empty] } },
  });
});
afterAll(async () => {
  const all = [ids.org, ids.other, ids.empty];
  await app.close();
  await db.auditLog.deleteMany({ where: { organizationId: { in: all } } });
  await db.session.deleteMany({ where: { organizationId: { in: all } } });
  await db.user.deleteMany({ where: { organizationId: { in: all } } });
  await db.doctor.deleteMany({ where: { organizationId: { in: all } } });
  await db.floor.deleteMany({ where: { organizationId: { in: all } } });
  await db.organization.deleteMany({ where: { id: { in: all } } });
  await db.$disconnect();
});

describe('access', () => {
  it('401 anonymous, 403 viewer, 403 foreign Origin, editor allowed', async () => {
    for (const url of ['/api/doctors/import/preview', '/api/doctors/import']) {
      expect((await post(url, undefined, { rows: [R(2)] })).statusCode).toBe(401);
      expect((await post(url, 'viewer', { rows: [R(2)] })).statusCode).toBe(403);
      expect(
        (await post(url, 'admin', { rows: [R(2)] }, app, 'https://evil.example')).statusCode,
      ).toBe(403);
    }
    expect((await preview([R(2)], {}, 'editor')).statusCode).toBe(200);
  });
});

describe('preview', () => {
  it('writes nothing and counts add / update / unchanged / remove', async () => {
    await seed({ name: 'Однаковий', cabinet: '5' });
    await seed({ name: 'Змінений', cabinet: '5' });
    await seed({ name: 'Зайвий' });
    const rows = [
      R(2, { name: 'Однаковий', cabinet: '5' }),
      R(3, { name: 'Змінений', cabinet: '6' }),
      R(4, { name: 'Новий' }),
    ];
    const r = await preview(rows, { deleteMissing: true });
    expect(r.statusCode).toBe(200);
    const j = r.json();
    expect(j.summary).toEqual({
      total: 3,
      add: 1,
      update: 1,
      unchanged: 1,
      remove: 1,
      errors: 0,
      warnings: 1,
      limitExceeded: false,
    });
    expect(j.removed).toEqual([expect.objectContaining({ name: 'Зайвий' })]);
    expect(j.previewToken).toHaveLength(64);
    expect(await names()).toHaveLength(3);
    expect((await db.doctor.findFirstOrThrow({ where: { name: 'Змінений' } })).cabinet).toBe('5');
  });

  it('without deleteMissing nothing is counted as removed', async () => {
    await seed({ name: 'Зайвий' });
    const j = (await preview([R(2, { name: 'Новий' })])).json();
    expect(j.summary).toMatchObject({ add: 1, remove: 0 });
    expect(j.removed).toEqual([]);
  });

  it('matches by name when only the specialty changed', async () => {
    await seed({ name: 'Іваненко Іван', spec: 'Терапевт' });
    const j = (
      await preview([R(2, { name: 'іваненко  іван', spec: 'Кардіолог' })], { deleteMissing: true })
    ).json();
    expect(j.summary).toMatchObject({ add: 0, update: 1, remove: 0 });
  });

  it('keeps two doctors with the same name apart by specialty', async () => {
    await seed({ name: 'Однофамілець', spec: 'А' });
    await seed({ name: 'Однофамілець', spec: 'Б' });
    const j = (
      await preview(
        [R(2, { name: 'Однофамілець', spec: 'А' }), R(3, { name: 'Однофамілець', spec: 'Б' })],
        { deleteMissing: true },
      )
    ).json();
    expect(j.summary).toMatchObject({ add: 0, update: 0, unchanged: 2, remove: 0 });
  });

  it('reports duplicate rows as blocking errors', async () => {
    const j = (await preview([R(2, { name: 'Дубль' }), R(7, { name: 'дубль' })])).json();
    expect(j.summary.errors).toBe(1);
    expect(j.errors[0]).toMatchObject({ code: 'duplicate_row', row: 7 });
    expect(j.errors[0].message).toContain('2');
  });

  it('reports unknown floors, bad hours, unsafe text per row; no echo of unsafe text', async () => {
    const r = await preview([
      R(2, { floor: 7 }),
      R(3, { hours: ['8-14', '', '', '', ''] }),
      R(4, { name: 'Секрет‮ім’я' }),
      R(5, { spec: '' }),
      R(6, { note: 'a​b' }),
    ]);
    const j = r.json();
    expect(j.errors.map((e: { code: string; row: number }) => [e.row, e.code])).toEqual([
      [2, 'floor_unknown'],
      [3, 'hours_invalid'],
      [4, 'field_invalid'],
      [5, 'spec_missing'],
      [6, 'field_invalid'],
    ]);
    expect(j.errors[0].message).toContain('оверх 7');
    expect(JSON.stringify(j)).not.toContain('Секрет');
  });

  it('409 no_floors when the organization has no floors', async () => {
    const r = await preview([R(2)], {}, 'empty');
    expect(r.statusCode).toBe(409);
    expect(r.json().error.code).toBe('no_floors');
    expect((await commit([R(2)], 'a'.repeat(64), {}, 'empty')).json().error.code).toBe('no_floors');
  });

  it('caps listed issues at 100 and flags truncation', async () => {
    const j = (
      await preview(Array.from({ length: 150 }, (_v, i) => R(i + 2, { floor: 7 })))
    ).json();
    expect(j.summary.errors).toBe(150);
    expect(j.errors).toHaveLength(100);
    expect(j.issuesTruncated).toBe(true);
  });

  it('caps the removal list at 50 but counts all', async () => {
    for (let i = 0; i < 60; i++) await seed({ name: `Старий ${i}`, sortOrder: i });
    const j = (await preview([R(2, { name: 'Новий' })], { deleteMissing: true })).json();
    expect(j.summary.remove).toBe(60);
    expect(j.removed).toHaveLength(50);
  });
});

describe('commit', () => {
  it('applies the previewed plan: merge keeps ids, translations, isOff and sortOrder', async () => {
    const tr = { en: { spec: 'Therapist', name: 'X', note: '' } };
    const keep = await seed({
      name: 'Іваненко Іван',
      cabinet: '1',
      translations: tr,
      isOff: true,
      sortOrder: 7,
      note: 'стара',
    });
    const stay = await seed({ name: 'Залишається', sortOrder: 8 });
    const rows = [
      R(2, {
        name: 'Іваненко Іван',
        cabinet: '9',
        hours: ['8:00 - 14:00', '', '', '', ''],
        note: 'нова',
      }),
      R(3, { name: 'Новий А' }),
      R(4, { name: 'Новий Б', floor: 2 }),
    ];
    const p = (await preview(rows)).json();
    const r = await commit(rows, p.previewToken);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ add: 2, update: 1, unchanged: 0, remove: 0 });
    const d = await db.doctor.findUniqueOrThrow({ where: { id: keep.id } });
    expect(d).toMatchObject({
      cabinet: '9',
      note: 'нова',
      isOff: true,
      sortOrder: 7,
      translations: tr,
    });
    expect(d.hours).toEqual(['08:00–14:00', '', '', '', '']);
    expect(await db.doctor.count({ where: { id: stay.id } })).toBe(1);
    const a = await db.doctor.findFirstOrThrow({ where: { name: 'Новий А' } });
    const b = await db.doctor.findFirstOrThrow({ where: { name: 'Новий Б' } });
    expect(a).toMatchObject({
      organizationId: ids.org,
      floorId: ids.f1,
      sortOrder: 9,
      isOff: false,
      translations: {},
    });
    expect(b).toMatchObject({ organizationId: ids.org, floorId: ids.f2, sortOrder: 0 });
  });

  it('appends new doctors in file order after the existing ones of the floor', async () => {
    const rows = ['Я', 'Б', 'А'].map((n, i) => R(i + 2, { name: n }));
    await commit(rows, (await preview(rows)).json().previewToken);
    expect(await names()).toEqual(['Я', 'Б', 'А']);
  });

  it('sets isOff from the marker but never clears it', async () => {
    const off = await seed({ name: 'Вимкнений', isOff: true });
    const on = await seed({ name: 'Увімкнений', isOff: false });
    const rows = [R(2, { name: 'Вимкнений' }), R(3, { name: 'Увімкнений', isOff: true })];
    await commit(rows, (await preview(rows)).json().previewToken);
    expect((await db.doctor.findUniqueOrThrow({ where: { id: off.id } })).isOff).toBe(true);
    expect((await db.doctor.findUniqueOrThrow({ where: { id: on.id } })).isOff).toBe(true);
  });

  it('moving to another floor puts the doctor at the end of it', async () => {
    const d = await seed({ name: 'Рухомий' });
    await seed({ name: 'Там', floorId: ids.f2, sortOrder: 3 });
    const rows = [R(2, { name: 'Рухомий', floor: 2 })];
    await commit(rows, (await preview(rows)).json().previewToken);
    expect(await db.doctor.findUniqueOrThrow({ where: { id: d.id } })).toMatchObject({
      floorId: ids.f2,
      sortOrder: 4,
    });
  });

  it('keeps the floor of a matched doctor when the file has no floor value', async () => {
    const d = await seed({ name: 'На другому', floorId: ids.f2, cabinet: '1' });
    const rows = [R(2, { name: 'На другому', cabinet: '2' })];
    await commit(rows, (await preview(rows)).json().previewToken);
    expect(await db.doctor.findUniqueOrThrow({ where: { id: d.id } })).toMatchObject({
      floorId: ids.f2,
      cabinet: '2',
    });
  });

  it('puts new doctors without a floor on floor 1', async () => {
    const rows = [R(2, { name: 'Без поверху' })];
    await commit(rows, (await preview(rows)).json().previewToken);
    expect((await db.doctor.findFirstOrThrow({ where: { name: 'Без поверху' } })).floorId).toBe(
      ids.f1,
    );
  });

  it('deleteMissing removes doctors that are not in the file', async () => {
    await seed({ name: 'Зайвий' });
    const rows = [R(2, { name: 'Лишається' })];
    const p = (await preview(rows, { deleteMissing: true })).json();
    expect((await commit(rows, p.previewToken, { deleteMissing: true })).json()).toEqual({
      add: 1,
      update: 0,
      unchanged: 0,
      remove: 1,
    });
    expect(await names()).toEqual(['Лишається']);
  });

  it('is all or nothing: an error row blocks the commit and nothing is written (rollback)', async () => {
    await seed({ name: 'Існуючий', cabinet: '1' });
    const rows = [
      R(2, { name: 'Існуючий', cabinet: '2' }),
      R(3, { name: 'Гарний' }),
      R(4, { name: 'Поганий', floor: 7 }),
    ];
    const p = (await preview(rows, { deleteMissing: true })).json();
    const r = await commit(rows, p.previewToken, { deleteMissing: true });
    expect(r.statusCode).toBe(409);
    expect(r.json().error.code).toBe('import_has_errors');
    expect(await names()).toEqual(['Існуючий']);
    expect((await db.doctor.findFirstOrThrow()).cabinet).toBe('1');
  });

  it('requires a preview token (400) and rejects a stale one (409 import_stale)', async () => {
    const d = await seed({ name: 'Стейл' });
    const rows = [R(2, { name: 'Стейл', cabinet: '5' })];
    expect((await commit(rows, undefined)).statusCode).toBe(400);
    const p = (await preview(rows)).json();
    await app.inject({
      method: 'PATCH',
      url: `/api/doctors/${d.id}`,
      headers: { origin: ORIGIN, cookie: cookies.admin! },
      payload: { note: 'правка' },
    });
    const r = await commit(rows, p.previewToken);
    expect(r.statusCode).toBe(409);
    expect(r.json().error.code).toBe('import_stale');
    expect((await db.doctor.findUniqueOrThrow({ where: { id: d.id } })).cabinet).toBe('1');
    expect((await commit(rows, 'f'.repeat(64))).json().error.code).toBe('import_stale');
  });

  it('a stale token after a floor change is rejected too', async () => {
    const rows = [R(2)];
    const p = (await preview(rows)).json();
    await db.floor.update({ where: { id: ids.f2 }, data: { number: 3 } });
    try {
      expect((await commit(rows, p.previewToken)).json().error.code).toBe('import_stale');
    } finally {
      await db.floor.update({ where: { id: ids.f2 }, data: { number: 2 } });
    }
  });

  it('enforces 2000 doctors on the result: existing + add - remove', async () => {
    await db.doctor.createMany({
      data: Array.from({ length: 2000 }, (_v, i) => ({
        organizationId: ids.org,
        floorId: ids.f1,
        spec: 'С',
        name: `Л ${i}`,
        hours: ['', '', '', '', ''],
        sortOrder: i,
      })),
    });
    const rows = [R(2, { name: 'Зайвий новий' })];
    const p = (await preview(rows)).json();
    expect(p.summary.limitExceeded).toBe(true);
    const r = await commit(rows, p.previewToken);
    expect(r.statusCode).toBe(409);
    expect(r.json().error.code).toBe('doctor_limit');
    expect(await db.doctor.count({ where: { organizationId: ids.org } })).toBe(2000);
    // with deleteMissing the result is 1 doctor: allowed
    const p2 = (await preview(rows, { deleteMissing: true })).json();
    expect(p2.summary.limitExceeded).toBe(false);
    expect((await commit(rows, p2.previewToken, { deleteMissing: true })).statusCode).toBe(200);
    expect(await db.doctor.count({ where: { organizationId: ids.org } })).toBe(1);
  }, 60_000);

  it('imports 2000 rows within the transaction budget', async () => {
    const rows = Array.from({ length: 2000 }, (_v, i) => R(i + 2, { name: `Масовий ${i}` }));
    const p = (await preview(rows)).json();
    expect(p.summary.add).toBe(2000);
    expect((await commit(rows, p.previewToken)).json().add).toBe(2000);
    expect(await db.doctor.count({ where: { organizationId: ids.org } })).toBe(2000);
  }, 120_000);
});

describe('hostile input', () => {
  const bad: [string, unknown][] = [
    ['no rows', { rows: [] }],
    ['rows not array', { rows: 'x' }],
    ['body not an object', []],
    ['unknown top-level key', { rows: [R(2)], organizationId: 'x' }],
    ['unknown row key', { rows: [{ ...R(2), organizationId: 'x' }] }],
    ['row id key', { rows: [{ ...R(2), id: 'x' }] }],
    ['floor float', { rows: [R(2, { floor: 1.5 })] }],
    ['floor string', { rows: [R(2, { floor: '1' })] }],
    ['isOff false', { rows: [R(2, { isOff: false })] }],
    ['hours of 4', { rows: [R(2, { hours: ['', '', '', ''] })] }],
    ['hours not strings', { rows: [R(2, { hours: [1, 2, 3, 4, 5] })] }],
    ['cell over 1000', { rows: [R(2, { note: 'x'.repeat(1001) })] }],
    ['row 0', { rows: [R(0)] }],
    ['over 2000 rows', { rows: Array.from({ length: 2001 }, (_v, i) => R(i + 1)) }],
    ['deleteMissing string', { rows: [R(2)], deleteMissing: 'yes' }],
    ['token of wrong length', { rows: [R(2)], previewToken: 'abc' }],
    ['__proto__ key', JSON.parse('{"rows":[{"__proto__":{"x":1},"row":2}]}')],
  ];
  it.each(bad)('rejects %s with 400 on both routes', async (_n, body) => {
    for (const url of ['/api/doctors/import/preview', '/api/doctors/import']) {
      const r = await post(url, 'admin', body);
      expect(r.statusCode, url).toBe(400);
      expect(['validation_error', 'bad_request']).toContain(r.json().error.code);
    }
    expect(await db.doctor.count({ where: { organizationId: ids.org } })).toBe(0);
  });

  it('413 above 2 MiB', async () => {
    const r = await post('/api/doctors/import/preview', 'admin', {
      rows: [R(2)],
      pad: 'x'.repeat(2.2 * 1024 * 1024),
    });
    expect(r.statusCode).toBe(413);
    expect(r.json().error.code).toBe('payload_too_large');
  });

  it('an ordinary route still has the 1 MiB limit', async () => {
    const r = await post('/api/doctors', 'admin', { pad: 'x'.repeat(1.2 * 1024 * 1024) });
    expect(r.statusCode).toBe(413);
  });
});

describe('tenant isolation', () => {
  it('never reads, matches, changes or deletes another organization', async () => {
    const foreign = await seed(
      {
        name: 'Лікар 2',
        cabinet: 'чужий',
        translations: { en: { spec: 'x', name: 'y', note: '' } },
      },
      ids.other,
      ids.otherF1,
    );
    const foreign2 = await seed({ name: 'Інший чужий' }, ids.other, ids.otherF1);
    const mine = await seed({ name: 'Мій' });
    const rows = [R(2, { cabinet: 'мій' })];
    const p = (await preview(rows, { deleteMissing: true })).json();
    expect(p.summary).toMatchObject({ add: 1, update: 0, remove: 1 });
    expect(p.removed.map((x: { id: string }) => x.id)).toEqual([mine.id]);
    expect((await commit(rows, p.previewToken, { deleteMissing: true })).statusCode).toBe(200);
    const f = await db.doctor.findUniqueOrThrow({ where: { id: foreign.id } });
    expect(f).toMatchObject({ cabinet: 'чужий', organizationId: ids.other });
    expect(await db.doctor.count({ where: { id: foreign2.id } })).toBe(1);
    expect(await names(ids.other)).toHaveLength(2);
    expect(await db.doctor.count({ where: { name: 'Лікар 2', organizationId: ids.org } })).toBe(1);
  });

  it('a floor number that exists only in another organization is floor_unknown', async () => {
    const j = (await preview([R(2, { floor: 9 })])).json();
    expect(j.errors).toEqual([expect.objectContaining({ code: 'floor_unknown', row: 2 })]);
    expect((await preview([R(2, { floor: 9 })], {}, 'other')).json().summary.errors).toBe(0);
  });

  it('an update never moves a doctor to a floor of another organization', async () => {
    const rows = [R(2, { floor: 9 })];
    const p = (await preview(rows)).json();
    expect((await commit(rows, p.previewToken)).statusCode).toBe(409);
    expect(await db.doctor.count({ where: { floorId: ids.otherF9 } })).toBe(0);
  });
});

describe('audit and rate limit', () => {
  it('journals counters only: no names, notes or cabinets', async () => {
    const rows = [
      R(2, { name: 'Унікальне Прізвище', note: 'унікальна примітка', cabinet: 'К-777' }),
    ];
    const p = (await preview(rows)).json();
    await commit(rows, p.previewToken);
    await app.auditIdle();
    const list = await db.auditLog.findMany({
      where: { organizationId: ids.org, entity: 'doctor-import' },
      orderBy: { createdAt: 'asc' },
    });
    expect(list.map((r) => r.action)).toEqual(['import-preview', 'import']);
    expect(list[1]!.details).toMatchObject({
      total: 1,
      add: 1,
      update: 0,
      unchanged: 0,
      remove: 0,
      errors: 0,
      deleteMissing: false,
    });
    const text = JSON.stringify(list);
    for (const s of ['Унікальне', 'унікальна', 'К-777']) expect(text).not.toContain(s);
    expect(list.every((r) => r.actor === L.admin)).toBe(true);
  });

  it('a failed commit is not journaled as an import', async () => {
    await commit([R(2, { floor: 7 })], 'a'.repeat(64));
    expect(
      (await app.auditIdle(),
      await db.auditLog.count({ where: { organizationId: ids.org, entity: 'doctor-import' } })),
    ).toBe(0);
  });

  it('limits to 10 calls per minute per user (429), other users are not affected', async () => {
    const limited = await buildApp({ config, db, checkDb: async () => {}, auth: limits });
    try {
      for (let i = 0; i < 10; i++)
        expect(
          (await post('/api/doctors/import/preview', 'admin', { rows: [R(2)] }, limited))
            .statusCode,
        ).toBe(200);
      const r = await post('/api/doctors/import/preview', 'admin', { rows: [R(2)] }, limited);
      expect(r.statusCode).toBe(429);
      expect(r.json().error.code).toBe('too_many_requests');
      expect(
        (await post('/api/doctors/import/preview', 'editor', { rows: [R(2)] }, limited)).statusCode,
      ).toBe(200);
    } finally {
      await limited.close();
    }
  }, 60_000);
});
