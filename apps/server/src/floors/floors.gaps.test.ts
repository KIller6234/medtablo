// Extra edge cases for task 2.4 (test-engineer): delete race, shelter text, tenants, import interplay.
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
  admin: 'flrg-admin',
  editor: 'flrg-editor',
  viewer: 'flrg-viewer',
  other: 'flrg-other',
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
  ids.org = (await db.organization.create({ data: { name: 'Floors gaps clinic' } })).id;
  ids.other = (await db.organization.create({ data: { name: 'Floors gaps other clinic' } })).id;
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

const auditRows = async () => {
  await settle();
  return db.auditLog.findMany({
    where: { organizationId: ids.org, entity: 'floor' },
    orderBy: { createdAt: 'asc' },
  });
};

describe('gaps: delete race and audit', () => {
  it('two parallel DELETEs of one empty floor: one 204, the other 404, one audit row', async () => {
    const f = await add(3);
    const rs = await Promise.all([
      call('DELETE', `/api/floors/${f.id}`, 'admin'),
      call('DELETE', `/api/floors/${f.id}`, 'admin'),
    ]);
    expect(rs.map((r) => r.statusCode).sort()).toEqual([204, 404]);
    const rows = (await auditRows()).filter((r) => r.entityId === f.id);
    expect(rows).toHaveLength(2); // create + exactly one delete
  });

  it('DELETE of an already deleted floor is 404 and writes no audit row', async () => {
    const f = await add(3);
    expect((await call('DELETE', `/api/floors/${f.id}`, 'admin')).statusCode).toBe(204);
    expect((await call('DELETE', `/api/floors/${f.id}`, 'admin')).statusCode).toBe(404);
    expect((await auditRows()).filter((r) => r.entityId === f.id)).toHaveLength(2);
  });
});

describe('gaps: shelter text', () => {
  it('empty and whitespace-only shelter clear the text; audit lists only the field name', async () => {
    const f = await add(1, { shelter: 'Підвал, корпус 2' });
    for (const v of ['', '   \n  ']) {
      await call('PATCH', `/api/floors/${f.id}`, 'admin', { shelter: 'x' });
      const r = await call('PATCH', `/api/floors/${f.id}`, 'admin', { shelter: v });
      expect(r.statusCode).toBe(200);
      expect(r.json().shelter).toBe('');
      expect((await list())[0]!.shelter).toBe('');
    }
    const rows = await auditRows();
    expect(rows.at(-1)!.details).toMatchObject({ fields: ['shelter'] });
  });

  it('POST without shelter stores an empty string; a clear does not touch the name', async () => {
    const f = await add(1, { name: 'Перший' });
    expect(f.shelter).toBe('');
    await call('PATCH', `/api/floors/${f.id}`, 'admin', { shelter: 'a' });
    const r = await call('PATCH', `/api/floors/${f.id}`, 'admin', { shelter: '' });
    expect(r.json()).toMatchObject({ name: 'Перший', shelter: '' });
  });

  it('multi-line: CRLF normalised, 6 lines ok, 7 rejected, 500 chars ok, 501 rejected', async () => {
    const six = Array.from({ length: 6 }, (_, i) => `рядок ${i}`);
    let r = await call('POST', '/api/floors', 'admin', { number: 1, shelter: six.join('\r\n') });
    expect(r.statusCode).toBe(201);
    expect(r.json().shelter).toBe(six.join('\n'));
    r = await call('POST', '/api/floors', 'admin', {
      number: 2,
      shelter: [...six, 'ще'].join('\n'),
    });
    expect(r.statusCode).toBe(400);
    r = await call('POST', '/api/floors', 'admin', { number: 3, shelter: 'я'.repeat(500) });
    expect(r.statusCode).toBe(201);
    r = await call('POST', '/api/floors', 'admin', { number: 4, shelter: 'я'.repeat(501) });
    expect(r.statusCode).toBe(400);
    r = await call('POST', '/api/floors', 'admin', { number: 5, shelter: 'a\u0000b' });
    expect(r.statusCode).toBe(400);
  });
});

describe('gaps: tenants, roles, counters', () => {
  it('the same number in two organizations is allowed and independent', async () => {
    await add(5);
    const r = await call('POST', '/api/floors', 'other', { number: 5, name: 'Чужий' });
    expect(r.statusCode).toBe(201);
    const mine = await list();
    expect(mine).toHaveLength(1);
    expect(mine[0]!.name).toBe('');
    const foreign = r.json() as Item;
    expect(
      (await call('PATCH', `/api/floors/${foreign.id}`, 'admin', { name: 'x' })).statusCode,
    ).toBe(404);
    expect((await call('DELETE', `/api/floors/${foreign.id}`, 'admin')).statusCode).toBe(404);
    expect(await db.floor.count({ where: { id: foreign.id } })).toBe(1);
  });

  it('viewer gets 403 on POST, PATCH and DELETE and nothing changes', async () => {
    const f = await add(1, { name: 'A' });
    const rs = await Promise.all([
      call('POST', '/api/floors', 'viewer', { number: 2 }),
      call('PATCH', `/api/floors/${f.id}`, 'viewer', { name: 'B' }),
      call('DELETE', `/api/floors/${f.id}`, 'viewer'),
    ]);
    expect(rs.map((r) => r.statusCode)).toEqual([403, 403, 403]);
    expect(await list('viewer')).toMatchObject([{ id: f.id, name: 'A' }]);
  });

  it('delete with only a screen, only a doctor, then free; counters follow every change', async () => {
    const f = await add(2);
    const screen = await db.screen.create({
      data: { organizationId: ids.org, name: 'S', floorId: f.id },
    });
    await db.screen.create({ data: { organizationId: ids.org, name: 'All', floorId: null } });
    expect((await list())[0]).toMatchObject({ doctors: 0, screens: 1 });
    let r = await call('DELETE', `/api/floors/${f.id}`, 'admin');
    expect(r.statusCode).toBe(409);
    expect(r.json().error.details).toMatchObject({ doctors: 0, screens: 1 });
    await db.screen.update({ where: { id: screen.id }, data: { floorId: null } });
    const doc = await db.doctor.create({
      data: {
        organizationId: ids.org,
        floorId: f.id,
        spec: 'T',
        name: 'Тест',
        cabinet: '1',
        hours: ['', '', '', '', ''],
      } as never,
    });
    expect((await list())[0]).toMatchObject({ doctors: 1, screens: 0 });
    r = await call('DELETE', `/api/floors/${f.id}`, 'admin');
    expect(r.statusCode).toBe(409);
    await db.doctor.delete({ where: { id: doc.id } });
    expect((await list())[0]).toMatchObject({ doctors: 0, screens: 0 });
    expect((await call('DELETE', `/api/floors/${f.id}`, 'admin')).statusCode).toBe(204);
    expect(await db.screen.findUniqueOrThrow({ where: { id: screen.id } })).toMatchObject({
      floorId: null,
    });
  });

  it('a number change keeps doctors and makes an earlier import preview token stale', async () => {
    const f = await add(1);
    await add(2);
    const rows = [
      {
        row: 2,
        spec: 'Терапевт',
        name: 'Новий Лікар',
        cabinet: '1',
        floor: 1,
        hours: ['', '', '', '', ''],
        note: '',
        isOff: null,
      },
    ];
    const p = (await call('POST', '/api/doctors/import/preview', 'admin', { rows })).json();
    expect(p.previewToken).toBeTruthy();
    await call('PATCH', `/api/floors/${f.id}`, 'admin', { number: 9 });
    const c = await call('POST', '/api/doctors/import', 'admin', {
      rows,
      previewToken: p.previewToken,
    });
    expect(c.statusCode).toBe(409);
    expect(c.json().error.code).toBe('import_stale');
    expect(await db.doctor.count({ where: { organizationId: ids.org } })).toBe(0);
  });

  it('a floor deleted between import preview and commit: 409, nothing written', async () => {
    const f = await add(1);
    await add(2);
    const rows = [
      {
        row: 2,
        spec: 'Терапевт',
        name: 'Новий Лікар',
        cabinet: '1',
        floor: 1,
        hours: ['', '', '', '', ''],
        note: '',
        isOff: null,
      },
    ];
    const p = (await call('POST', '/api/doctors/import/preview', 'admin', { rows })).json();
    await call('DELETE', `/api/floors/${f.id}`, 'admin');
    const c = await call('POST', '/api/doctors/import', 'admin', {
      rows,
      previewToken: p.previewToken,
    });
    expect(c.statusCode).toBe(409);
    expect(await db.doctor.count({ where: { organizationId: ids.org } })).toBe(0);
  });

  it('100 floors then 101st is 409 floor_limit; deleting one frees a slot', async () => {
    await db.floor.createMany({
      data: Array.from({ length: 100 }, (_, i) => ({
        organizationId: ids.org,
        number: i - 20,
        name: '',
      })),
    });
    expect((await call('POST', '/api/floors', 'admin', { number: 80 })).json().error.code).toBe(
      'floor_limit',
    );
    const first = (await list())[0]!;
    expect((await call('DELETE', `/api/floors/${first.id}`, 'admin')).statusCode).toBe(204);
    expect((await call('POST', '/api/floors', 'admin', { number: 80 })).statusCode).toBe(201);
  });
});
