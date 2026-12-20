// P6.7 (ADR 0043): the read-only API key. Cabinet (roles, one-time display, hash only, limit, option,
// journal), public read (another clinic, bad / revoked / rotated keys, access states, GET only, limits,
// logs).
import { API_KEY_RE, publicScheduleSchema, type PublicSchedule } from '@medtablo/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { invalidateEntitlements } from '../platform/entitlements/index.js';
import { errCode, makeKit, sha256, type Kit } from '../screens/test-kit.js';

const DAY = 86_400_000;
const KEYS = '/api/api-keys';
const SCHEDULE = '/api/public/v1/schedule';
let k: Kit;

beforeAll(async () => {
  k = await makeKit({
    prefix: 'pak',
    logLevel: 'info',
    app: { publicApi: { rate: { address: 30, failures: 4, key: 5 } } },
  });
}, 600_000);

const orgs = () => ({ organizationId: { in: [k.ids.org, k.ids.other] } });

type Status = 'trial' | 'active' | 'past_due' | 'suspended' | 'closed';
async function grant(
  status: Status | 'none' = 'active',
  opts: { options?: string[]; organizationId?: string; startsIn?: number } = {},
) {
  const organizationId = opts.organizationId ?? k.ids.org;
  await k.db.entitlement.deleteMany({ where: { organizationId } });
  if (status !== 'none') {
    const start = k.clock.now() + (opts.startsIn ?? -30 * DAY);
    await k.db.entitlement.create({
      data: {
        organizationId,
        productCode: 'medical',
        limits: { screens: 5, branches: 5, users: 5 },
        options: opts.options ?? ['api'],
        startsAt: new Date(start),
        endsAt: new Date(start + 400 * DAY),
        status,
        createdBy: 'test',
      },
    });
  }
  invalidateEntitlements(organizationId);
}

async function wipe() {
  await k.db.apiKey.deleteMany({ where: orgs() });
  await k.db.doctor.deleteMany({ where: orgs() });
  await k.db.language.deleteMany({ where: orgs() });
  await k.db.entitlement.deleteMany({ where: orgs() });
  await k.db.branch.deleteMany({ where: orgs() });
}
beforeEach(async () => {
  await wipe();
  await k.reset();
  await grant();
  await grant('active', { organizationId: k.ids.other });
});
afterAll(async () => {
  await wipe();
  await k.close();
});

interface Issued {
  id: string;
  key: string;
  prefix: string;
  label: string;
  lastUsedAt: string | null;
}
async function create(body: object = {}, who = 'admin'): Promise<Issued> {
  const res = await k.call('POST', KEYS, who, body);
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as Issued;
}
let ipCounter = 10;
const nextIp = () => `10.20.30.${++ipCounter}`;
const read = (key?: string, ip = nextIp(), headers: Record<string, string> = {}) =>
  k.app.inject({
    method: 'GET',
    url: SCHEDULE,
    remoteAddress: ip,
    headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), ...headers },
  });
const schedule = async (key: string): Promise<PublicSchedule> => {
  const res = await read(key);
  expect(res.statusCode, res.body).toBe(200);
  return publicScheduleSchema.parse(res.json());
};

async function doctor(organizationId: string, over: Record<string, unknown> = {}) {
  return k.db.doctor.create({
    data: {
      organizationId,
      spec: 'Терапевт',
      name: 'Щербина Юлія',
      cabinet: '12',
      hours: ['08:00–14:00', '', '', '', ''],
      note: 'СЕКРЕТНА ПРИМІТКА',
      translations: {
        en: { spec: 'Therapist', name: 'Shcherbyna Yuliia', note: 'SECRET NOTE' },
      },
      ...over,
    },
  });
}

describe('cabinet: who and what', () => {
  it('admin only; anonymous, editor and viewer are refused on every route', async () => {
    const key = await create();
    const calls = [
      ['GET', KEYS],
      ['POST', KEYS],
      ['POST', `${KEYS}/${key.id}/regenerate`],
      ['DELETE', `${KEYS}/${key.id}`],
    ] as const;
    for (const [method, url] of calls) {
      expect((await k.call(method, url, undefined, {})).statusCode, `${method} anon`).toBe(401);
      for (const who of ['editor', 'viewer']) {
        expect((await k.call(method, url, who, {})).statusCode, `${method} ${who}`).toBe(403);
      }
    }
    expect((await k.call('GET', KEYS, 'admin')).statusCode).toBe(200);
  });

  it('shows the whole key once; the database keeps the hash and a prefix, the list nothing more', async () => {
    const a = await create({ label: 'Бухгалтерія' });
    const b = await create();
    expect(a.key).toMatch(API_KEY_RE);
    expect(a.key).not.toBe(b.key);
    expect(a.prefix).toBe(a.key.slice(0, 8));
    expect(a.label).toBe('Бухгалтерія');
    const row = await k.db.apiKey.findUniqueOrThrow({ where: { id: a.id } });
    expect(row.keyHash).toBe(sha256(a.key));
    expect(JSON.stringify(row)).not.toContain(a.key);
    expect(row.prefix).toBe(a.prefix);
    const list = await k.call('GET', KEYS, 'admin');
    expect(list.body).not.toContain(a.key);
    expect(list.body).not.toContain(row.keyHash);
    expect(list.headers['cache-control']).toBe('no-store');
    const body = list.json() as { keys: Record<string, unknown>[] };
    expect(body.keys.map((x) => Object.keys(x).sort())).toEqual([
      ['createdAt', 'id', 'label', 'lastUsedAt', 'prefix'],
      ['createdAt', 'id', 'label', 'lastUsedAt', 'prefix'],
    ]);
  });

  it('at most 3 active keys; a revoked one frees the place', async () => {
    const keys = [await create(), await create(), await create()];
    const over = await k.call('POST', KEYS, 'admin', {});
    expect([over.statusCode, errCode(over)]).toEqual([409, 'limit_reached']);
    expect((await k.call('DELETE', `${KEYS}/${keys[0]!.id}`, 'admin')).statusCode).toBe(204);
    await create();
  });

  it('refuses a long label and unknown fields', async () => {
    expect((await k.call('POST', KEYS, 'admin', { label: 'я'.repeat(81) })).statusCode).toBe(400);
    expect((await k.call('POST', KEYS, 'admin', { organizationId: 'x' })).statusCode).toBe(400);
  });

  it('needs the option `api` (and an access record at all)', async () => {
    await grant('active', { options: ['widget'] });
    for (const [method, url] of [
      ['GET', KEYS],
      ['POST', KEYS],
    ] as const) {
      const res = await k.call(method, url, 'admin', {});
      expect([res.statusCode, errCode(res)], method).toEqual([403, 'option_disabled']);
    }
    await grant('none');
    expect((await k.call('GET', KEYS, 'admin')).statusCode).toBe(403);
  });

  it('another clinic can neither see, rotate nor revoke the key', async () => {
    const mine = await create();
    const theirs = await create({ label: 'чужий' }, 'other');
    expect(((await k.call('GET', KEYS, 'other')).json() as { keys: unknown[] }).keys).toHaveLength(
      1,
    );
    for (const [method, url] of [
      ['POST', `${KEYS}/${mine.id}/regenerate`],
      ['DELETE', `${KEYS}/${mine.id}`],
    ] as const) {
      expect((await k.call(method, url, 'other', {})).statusCode, method).toBe(404);
    }
    expect((await read(mine.key)).statusCode).toBe(200);
    expect((await read(theirs.key)).statusCode).toBe(200);
  });

  it('create, rotate and revoke are journaled without the key', async () => {
    const first = await create({ label: 'ERP' });
    const rotated = (
      await k.call('POST', `${KEYS}/${first.id}/regenerate`, 'admin')
    ).json() as Issued;
    expect(await k.call('DELETE', `${KEYS}/${rotated.id}`, 'admin')).toMatchObject({
      statusCode: 204,
    });
    const rows = await k.db.auditLog.findMany({
      where: { ...orgs(), action: { startsWith: 'apikey.' } },
      orderBy: { createdAt: 'asc' },
    });
    expect(rows.map((r) => r.action)).toEqual([
      'apikey.create',
      'apikey.regenerate',
      'apikey.revoke',
    ]);
    expect(rows[1]!.details).toMatchObject({ prefix: rotated.prefix, oldPrefix: first.prefix });
    const dump = JSON.stringify(rows);
    for (const secret of [first.key, rotated.key, sha256(first.key), sha256(rotated.key)]) {
      expect(dump).not.toContain(secret);
    }
  });
});

describe('public read', () => {
  it('answers with the clinic schedule only, with no ids and no other clinic', async () => {
    const mine = await create();
    const floor = await k.db.floor.create({
      data: {
        organizationId: k.ids.org,
        number: 2,
        name: 'Другий',
        translations: { en: { name: 'Second' } },
      },
    });
    const d = await doctor(k.ids.org, { floorId: floor.id });
    const foreign = await doctor(k.ids.other, { name: 'Чужий Лікар' });
    const body = await schedule(mine.key);
    const doc = body.branches.flatMap((b) => b.floors).flatMap((f) => f.doctors);
    expect(doc).toHaveLength(1);
    expect(doc[0]).toMatchObject({
      name: 'Щербина Юлія',
      cabinet: '12',
      off: false,
      hours: ['08:00–14:00', '', '', '', ''],
      translations: { en: { spec: 'Therapist', name: 'Shcherbyna Yuliia' } },
    });
    const floors = body.branches.flatMap((b) => b.floors);
    expect(floors[0]).toMatchObject({
      number: 2,
      name: 'Другий',
      translations: { en: { name: 'Second' } },
    });
    const raw = JSON.stringify(body);
    for (const id of [d.id, foreign.id, floor.id, k.ids.org, k.ids.other, 'Чужий Лікар']) {
      expect(raw).not.toContain(id);
    }
    expect(body.stale).toBe(false);
    expect(raw).not.toContain('note');
    expect(raw).not.toContain('СЕКРЕТНА ПРИМІТКА');
    expect(raw).not.toContain('SECRET NOTE');
  });

  it('floors come from the doctors: none is cut or left nameless', async () => {
    const mine = await create();
    const floors = await Promise.all([1, 2, 3].map((n) => k.floor(n)));
    for (const f of floors) await doctor(k.ids.org, { floorId: f });
    const body = await schedule(mine.key);
    expect(body.branches[0]!.floors.map((f) => f.number)).toEqual([1, 2, 3]);
    expect(body.branches[0]!.floors.every((f) => f.doctors.length === 1)).toBe(true);
  });

  it('with access to one branch only, the other branch and its doctors stay out', async () => {
    const mine = await create();
    const open = await k.db.branch.create({
      data: { organizationId: k.ids.org, name: 'Відкрита' },
    });
    const hidden = await k.db.branch.create({
      data: { organizationId: k.ids.org, name: 'Закрита' },
    });
    await doctor(k.ids.org, { name: 'Видимий', branchId: open.id });
    await doctor(k.ids.org, { name: 'Прихований', branchId: hidden.id });
    await k.db.entitlement.updateMany({
      where: { organizationId: k.ids.org },
      data: { branchIds: [open.id] },
    });
    invalidateEntitlements(k.ids.org);
    const body = await schedule(mine.key);
    expect(body.branches.map((b) => b.name)).toEqual(['Відкрита']);
    const raw = JSON.stringify(body);
    expect(raw).toContain('Видимий');
    expect(raw).not.toContain('Прихований');
    expect(raw).not.toContain('Закрита');
  });

  it('every answer is no-store and varies by Authorization: 200, 401, 403, 429', async () => {
    const { key } = await create();
    const ok = await read(key);
    const bad = await read(undefined);
    await grant('closed');
    const denied = await read(key);
    for (const res of [ok, bad, denied]) {
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.headers.vary).toMatch(/Authorization/);
    }
    const ip = nextIp();
    for (let i = 0; i < 4; i++) await read(`mtk_${'D'.repeat(43)}`, ip);
    const limited = await read(key, ip);
    expect(limited.statusCode).toBe(429);
    expect(limited.headers['cache-control']).toBe('no-store');
    expect(limited.headers.vary).toMatch(/Authorization/);
  });

  it('rows without a branch belong to the first branch; branches are listed', async () => {
    const mine = await create();
    const first = await k.db.branch.create({ data: { organizationId: k.ids.org, name: 'Центр' } });
    const second = await k.db.branch.create({
      data: { organizationId: k.ids.org, name: 'Лівий берег' },
    });
    await doctor(k.ids.org, { name: 'Без філії' });
    await doctor(k.ids.org, { name: 'У другій', branchId: second.id });
    const body = await schedule(mine.key);
    expect(body.branches.map((b) => b.name)).toEqual([first.name, second.name]);
    const names = body.branches.map((b) => b.floors.flatMap((f) => f.doctors.map((x) => x.name)));
    expect(names).toEqual([['Без філії'], ['У другій']]);
  });

  it('an empty clinic is an empty schedule, not an error', async () => {
    const body = await schedule((await create()).key);
    expect(body.branches.flatMap((b) => b.floors)).toEqual([]);
  });

  it('an unavailable day or a doctor who is off has no hours', async () => {
    const key = await create();
    await doctor(k.ids.org, { isOff: true });
    const [only] = (await schedule(key.key)).branches.flatMap((b) =>
      b.floors.flatMap((f) => f.doctors),
    );
    expect(only).toMatchObject({ off: true, hours: ['', '', '', '', ''] });
  });

  it('every refused key gets the same 401: missing, malformed, unknown, revoked, rotated', async () => {
    const gone = await create();
    const old = await create();
    await k.call('DELETE', `${KEYS}/${gone.id}`, 'admin');
    const fresh = (await k.call('POST', `${KEYS}/${old.id}/regenerate`, 'admin')).json() as Issued;
    const unknown = `mtk_${'A'.repeat(43)}`;
    const bodies = new Set<string>();
    for (const [key, headers] of [
      [undefined, {}],
      [gone.key, {}],
      [old.key, {}],
      [unknown, {}],
      ['nonsense', {}],
      [undefined, { authorization: 'Basic abc' }],
      [undefined, { authorization: `Bearer ${fresh.key} extra` }],
    ] as const) {
      const res = await read(key, nextIp(), headers);
      expect(res.statusCode, String(key)).toBe(401);
      expect(res.headers['www-authenticate']).toBe('Bearer');
      bodies.add(res.body);
    }
    expect(bodies.size).toBe(1);
    expect((await read(fresh.key)).statusCode).toBe(200);
  });

  it('the key is taken from the header only, never from the address', async () => {
    const { key } = await create();
    const res = await k.app.inject({
      method: 'GET',
      url: `${SCHEDULE}?key=${key}&api_key=${key}`,
      remoteAddress: nextIp(),
    });
    expect(res.statusCode).toBe(401);
  });

  it('a revoked key stops at once', async () => {
    const a = await create();
    expect((await read(a.key)).statusCode).toBe(200);
    await k.call('DELETE', `${KEYS}/${a.id}`, 'admin');
    expect((await read(a.key)).statusCode).toBe(401);
  });

  it('a key of a deleted clinic does not answer', async () => {
    const a = await create();
    await k.db.organization.update({ where: { id: k.ids.org }, data: { deletedAt: new Date() } });
    try {
      expect((await read(a.key)).statusCode).toBe(401);
    } finally {
      await k.db.organization.update({ where: { id: k.ids.org }, data: { deletedAt: null } });
    }
  });

  it('reads only: other methods are not routes', async () => {
    const { key } = await create();
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'] as const) {
      const res = await k.app.inject({
        method,
        url: SCHEDULE,
        remoteAddress: nextIp(),
        headers: { authorization: `Bearer ${key}`, origin: 'https://admin.example.org' },
        ...(method === 'HEAD' ? {} : { payload: {} }),
      });
      expect([404, 405], method).toContain(res.statusCode);
    }
    expect(await k.db.doctor.count({ where: orgs() })).toBe(0);
  });

  it('the key does not open the cabinet API', async () => {
    const { key } = await create();
    const res = await k.app.inject({
      method: 'GET',
      url: '/api/doctors',
      headers: { authorization: `Bearer ${key}` },
    });
    expect(res.statusCode).toBe(401);
  });

  it('stamps lastUsedAt', async () => {
    const a = await create();
    expect(a.lastUsedAt).toBeNull();
    await read(a.key);
    const list = (await k.call('GET', KEYS, 'admin')).json() as { keys: Issued[] };
    expect(list.keys[0]!.lastUsedAt).not.toBeNull();
  });

  it('nothing of the key is written to the logs', async () => {
    const a = await create();
    await read(a.key);
    await read(`mtk_${'B'.repeat(43)}`);
    const text = k.logs.join('\n');
    expect(text.length).toBeGreaterThan(0);
    for (const secret of [a.key, sha256(a.key), 'B'.repeat(43)]) expect(text).not.toContain(secret);
  });
});

describe('public read: access states (same rules as the widget)', () => {
  it.each([
    ['closed', 403],
    ['trial', 200],
    ['active', 200],
    ['past_due', 200],
    ['suspended', 200],
  ] as const)('%s', async (status, code) => {
    const { key } = await create();
    await grant(status);
    const res = await read(key);
    expect(res.statusCode, res.body).toBe(code);
    if (status === 'suspended') expect((res.json() as PublicSchedule).stale).toBe(true);
    if (code === 403) expect(errCode(res)).toBe('access_denied');
  });

  it('not started, no access record and the option off give 403', async () => {
    const { key } = await create();
    await grant('active', { startsIn: 5 * DAY });
    expect((await read(key)).statusCode).toBe(403);
    await grant('none');
    expect((await read(key)).statusCode).toBe(403);
    await grant('active', { options: ['widget'] });
    expect((await read(key)).statusCode).toBe(403);
  });
});

describe('public read: limits', () => {
  it('one key: 5 per minute in this test, then 429 with Retry-After; the next minute is free', async () => {
    const { key } = await create();
    for (let i = 0; i < 5; i++) expect((await read(key, nextIp())).statusCode).toBe(200);
    const over = await read(key, nextIp());
    expect(over.statusCode).toBe(429);
    expect(Number(over.headers['retry-after'])).toBeGreaterThan(0);
    k.clock.advance(61_000);
    expect((await read(key, nextIp())).statusCode).toBe(200);
  });

  it('wrong keys from one address: blocked before the key is even checked, even a right one', async () => {
    const { key } = await create();
    const ip = nextIp();
    for (let i = 0; i < 4; i++)
      expect((await read(`mtk_${'C'.repeat(43)}`, ip)).statusCode).toBe(401);
    expect((await read(key, ip)).statusCode).toBe(429);
    expect((await read(key, nextIp())).statusCode).toBe(200);
    k.clock.advance(61_000);
    expect((await read(key, ip)).statusCode).toBe(200);
  });

  it('any request of one address counts, key or not', async () => {
    const ip = nextIp();
    for (let i = 0; i < 30; i++) expect((await read(undefined, ip)).statusCode).toBe(401);
    expect((await read(undefined, ip)).statusCode).toBe(429);
  });
});
