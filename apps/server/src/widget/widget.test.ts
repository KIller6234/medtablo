// Д5 (ADR 0040): keys in the cabinet, the public page and data, access statuses, limits, cache.
import { WIDGET_KEY_RE, widgetDataSchema, type WidgetData } from '@medtablo/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { invalidateEntitlements } from '../platform/entitlements/index.js';
import { errCode, makeKit, type Kit } from '../screens/test-kit.js';

const SHELL = '<!doctype html><title>widget</title>';
const DAY = 86_400_000;
let k: Kit;

beforeAll(async () => {
  k = await makeKit({ prefix: 'wdg', app: { widget: { shell: SHELL } } });
}, 600_000);

const orgs = () => ({ organizationId: { in: [k.ids.org, k.ids.other] } });

type Status = 'trial' | 'active' | 'past_due' | 'suspended' | 'closed';
async function grant(
  status: Status | 'none' = 'active',
  opts: {
    options?: string[];
    organizationId?: string;
    startsIn?: number;
    branchIds?: string[];
  } = {},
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
        options: opts.options ?? ['widget'],
        branchIds: opts.branchIds ?? [],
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
  await k.db.widgetKey.deleteMany({ where: orgs() });
  await k.db.doctor.deleteMany({ where: orgs() });
  await k.db.language.deleteMany({ where: orgs() });
  await k.db.entitlement.deleteMany({ where: orgs() });
}
beforeEach(async () => {
  await wipe();
  await k.reset();
  await k.db.branch.deleteMany({ where: orgs() });
  await grant();
  await grant('active', { organizationId: k.ids.other });
});
afterAll(async () => {
  await wipe();
  await k.db.branch.deleteMany({ where: orgs() });
  await k.close();
});

const KEYS = '/api/widget-keys';
interface Key {
  id: string;
  publicKey: string;
  allowedOrigins: string[];
  branchId: string | null;
  label: string;
}
async function create(body: object = {}, who = 'admin'): Promise<Key> {
  const res = await k.call('POST', KEYS, who, {
    consent: true,
    allowedOrigins: ['clinic.com.ua'],
    ...body,
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as Key;
}
const get = (url: string, ip?: string) =>
  k.app.inject({ method: 'GET', url, ...(ip ? { remoteAddress: ip } : {}) });
const page = (key: string, ip?: string) => get(`/widget/${key}`, ip);
const data = (key: string, query = '', ip?: string) =>
  get(`/api/widget/${key}/schedule${query}`, ip);
const json = async (key: string, query = ''): Promise<WidgetData> => {
  const res = await data(key, query);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as WidgetData;
};
const UNKNOWN = `wk_${'z'.repeat(22)}`;

async function doctor(floorId: string | null, over: Record<string, unknown> = {}) {
  return k.db.doctor.create({
    data: {
      organizationId: k.ids.org,
      floorId,
      spec: 'Терапевт',
      name: 'Щербина Юлія',
      cabinet: '12',
      hours: ['08:00–14:00', '', '', '', ''],
      note: 'СЕКРЕТНА ПРИМІТКА',
      ...over,
    },
  });
}
const names = (d: WidgetData) => d.floors.flatMap((f) => f.doctors.map((x) => x.name));

describe('cabinet: who and what', () => {
  it('admin only; anonymous, editor and viewer are refused on every route', async () => {
    const key = await create();
    const calls = [
      ['GET', KEYS],
      ['POST', KEYS],
      ['PATCH', `${KEYS}/${key.id}`],
      ['POST', `${KEYS}/${key.id}/regenerate`],
      ['DELETE', `${KEYS}/${key.id}`],
    ] as const;
    for (const [method, url] of calls) {
      expect((await k.call(method, url, undefined, {})).statusCode).toBe(401);
      for (const who of ['editor', 'viewer']) {
        expect((await k.call(method, url, who, {})).statusCode, `${method} ${who}`).toBe(403);
      }
    }
  });

  it('needs the consent; the key has 128 random bits; sites are normalized', async () => {
    const no = await k.call('POST', KEYS, 'admin', { allowedOrigins: [] });
    expect([no.statusCode, errCode(no)]).toEqual([400, 'consent_required']);
    const a = await create({ allowedOrigins: ['https://Clinic.com.ua/', 'clinic.com.ua'] });
    const b = await create({ label: 'Другий' });
    expect(a.publicKey).toMatch(WIDGET_KEY_RE);
    expect(a.publicKey).not.toBe(b.publicKey);
    expect(a.publicKey).not.toContain(k.ids.org);
    expect(a.allowedOrigins).toEqual(['https://clinic.com.ua']);
    const row = await k.db.widgetKey.findUnique({ where: { id: a.id } });
    expect(row!.consentBy).toBeTruthy();
    expect(row!.consentAt.getTime()).toBe(k.clock.now());
  });

  it('refuses a bad or an own site, a foreign branch and unknown fields', async () => {
    for (const bad of [
      'http://a.com',
      'https://a.com; script-src *',
      'https://admin.example.org',
    ]) {
      const res = await k.call('POST', KEYS, 'admin', { consent: true, allowedOrigins: [bad] });
      expect([res.statusCode, errCode(res)], bad).toEqual([400, 'invalid_origin']);
    }
    const foreign = await k.db.branch.create({ data: { organizationId: k.ids.other, name: 'x' } });
    const res = await k.call('POST', KEYS, 'admin', { consent: true, branchId: foreign.id });
    expect([res.statusCode, errCode(res)]).toEqual([400, 'branch_not_found']);
    const extra = await k.call('POST', KEYS, 'admin', { consent: true, organizationId: 'x' });
    expect(extra.statusCode).toBe(400);
  });

  it('at most 5 active keys; a revoked one frees a place', async () => {
    const made: Key[] = [];
    for (let i = 0; i < 5; i++) made.push(await create());
    const sixth = await k.call('POST', KEYS, 'admin', { consent: true });
    expect([sixth.statusCode, errCode(sixth)]).toEqual([409, 'limit_reached']);
    expect((await k.call('DELETE', `${KEYS}/${made[0]!.id}`, 'admin')).statusCode).toBe(204);
    await create();
  });

  it('another organization sees and touches nothing', async () => {
    const key = await create();
    const list = await k.call('GET', KEYS, 'other');
    expect((list.json() as { keys: Key[] }).keys).toEqual([]);
    for (const [method, url] of [
      ['PATCH', `${KEYS}/${key.id}`],
      ['POST', `${KEYS}/${key.id}/regenerate`],
      ['DELETE', `${KEYS}/${key.id}`],
    ] as const) {
      const res = await k.call(
        method,
        url,
        'other',
        method === 'PATCH' ? { label: 'x' } : undefined,
      );
      expect(res.statusCode, method).toBe(404);
    }
    expect((await data(key.publicKey)).statusCode).toBe(200);
  });

  it('update changes the sites at once; regenerate revokes the old key and keeps the settings', async () => {
    const key = await create({ label: 'Сайт' });
    expect((await page(key.publicKey)).headers['content-security-policy']).toContain(
      'https://clinic.com.ua',
    );
    const patched = await k.call('PATCH', `${KEYS}/${key.id}`, 'admin', {
      allowedOrigins: ['https://*.new.com.ua'],
    });
    expect(patched.statusCode).toBe(200);
    expect((await page(key.publicKey)).headers['content-security-policy']).toMatch(
      /frame-ancestors https:\/\/\*\.new\.com\.ua$/,
    );
    const res = await k.call('POST', `${KEYS}/${key.id}/regenerate`, 'admin');
    expect(res.statusCode).toBe(201);
    const next = res.json() as Key;
    expect(next.publicKey).not.toBe(key.publicKey);
    expect([next.label, next.allowedOrigins]).toEqual(['Сайт', ['https://*.new.com.ua']]);
    expect((await data(key.publicKey)).statusCode).toBe(404);
    expect((await data(next.publicKey)).statusCode).toBe(200);
    expect((await k.call('PATCH', `${KEYS}/${key.id}`, 'admin', {})).statusCode).toBe(404);
  });

  it('journals a replacement as its own action with the old and the new tail', async () => {
    const key = await create();
    const next = (await k.call('POST', `${KEYS}/${key.id}/regenerate`, 'admin')).json() as Key;
    const row = await k.db.auditLog.findFirstOrThrow({
      where: { organizationId: k.ids.org, action: 'widget.key.regenerate' },
      orderBy: { createdAt: 'desc' },
    });
    expect(row.details).toMatchObject({
      oldTail: key.publicKey.slice(-4),
      tail: next.publicKey.slice(-4),
      allowedOrigins: ['https://clinic.com.ua'],
    });
    expect(JSON.stringify(row)).not.toContain(key.publicKey);
  });

  it('journals create, update and revoke with the last 4 characters only', async () => {
    const key = await create();
    await k.call('PATCH', `${KEYS}/${key.id}`, 'admin', { label: 'x' });
    await k.call('DELETE', `${KEYS}/${key.id}`, 'admin');
    const rows = await k.db.auditLog.findMany({
      where: { organizationId: k.ids.org, action: { startsWith: 'widget.' } },
      orderBy: { createdAt: 'asc' },
    });
    expect(rows.map((r) => r.action).sort()).toEqual([
      'widget.key.create',
      'widget.key.revoke',
      'widget.key.update',
    ]);
    for (const r of rows) {
      expect(r.details).toMatchObject({
        allowedOrigins: ['https://clinic.com.ua'],
        branchId: null,
        tail: key.publicKey.slice(-4),
      });
    }
    const text = JSON.stringify(rows);
    expect(text).toContain(key.publicKey.slice(-4));
    expect(text).not.toContain(key.publicKey);
  });

  it('needs the option and an access; a suspended cabinet reads but cannot change', async () => {
    const key = await create();
    await grant('active', { options: ['queue'] });
    for (const [method, url] of [
      ['GET', KEYS],
      ['DELETE', `${KEYS}/${key.id}`],
    ] as const) {
      const res = await k.call(method, url, 'admin');
      expect([res.statusCode, errCode(res)], method).toEqual([403, 'option_disabled']);
    }
    await grant('none');
    const none = await k.call('GET', KEYS, 'admin');
    expect([none.statusCode, errCode(none)]).toEqual([403, 'option_disabled']);
    await grant('suspended');
    expect((await k.call('GET', KEYS, 'admin')).statusCode).toBe(200);
    const write = await k.call('POST', KEYS, 'admin', { consent: true });
    expect([write.statusCode, errCode(write)]).toEqual([403, 'access_suspended']);
  });

  it('a suspended cabinet may revoke a key, and nothing else', async () => {
    const key = await create();
    await json(key.publicKey);
    await grant('suspended');
    for (const [method, url] of [
      ['PATCH', `${KEYS}/${key.id}`],
      ['POST', `${KEYS}/${key.id}/regenerate`],
    ] as const) {
      const res = await k.call(method, url, 'admin', {});
      expect([res.statusCode, errCode(res)], method).toEqual([403, 'access_suspended']);
    }
    for (const who of ['editor', 'viewer']) {
      expect((await k.call('DELETE', `${KEYS}/${key.id}`, who)).statusCode).toBe(403);
    }
    expect((await k.call('DELETE', `${KEYS}/${key.id}`, 'admin')).statusCode).toBe(204);
    expect((await data(key.publicKey)).statusCode).toBe(404);
  });

  it('names the branch of every floor: a floor without one belongs to the first', async () => {
    const make = (name: string, day: number) =>
      k.db.branch.create({
        data: { organizationId: k.ids.org, name, createdAt: new Date(Date.UTC(2026, 0, day)) },
      });
    const first = await make('Перша', 1);
    const second = await make('Друга', 2);
    await k.floor(1);
    const floorId = await k.floor(2);
    await k.db.floor.update({ where: { id: floorId }, data: { branchId: second.id } });
    const floors = async () =>
      (
        (await k.call('GET', KEYS, 'admin')).json() as {
          floors: { number: number; branchId: string }[];
        }
      ).floors.map((f) => [f.number, f.branchId]);
    expect(await floors()).toEqual([
      [1, first.id],
      [2, second.id],
    ]);
    // Floors of a branch outside the access are not offered.
    await grant('active', { branchIds: [second.id] });
    expect(await floors()).toEqual([[2, second.id]]);
  });

  it('a key of a branch that left the access can be moved to all branches', async () => {
    const make = (name: string) =>
      k.db.branch.create({ data: { organizationId: k.ids.org, name } });
    const a = await make('А');
    const b = await make('Б');
    const key = await create({ branchId: a.id });
    await grant('active', { branchIds: [b.id] });
    expect((await data(key.publicKey)).statusCode).toBe(404);
    const res = await k.call('PATCH', `${KEYS}/${key.id}`, 'admin', { branchId: null });
    expect(res.statusCode, res.body).toBe(200);
    expect((await data(key.publicKey)).statusCode).toBe(200);
  });

  it('lists what the generator needs, without consent data', async () => {
    const floorId = await k.floor(2);
    await create();
    const body = (await k.call('GET', KEYS, 'admin')).json() as Record<string, unknown>;
    expect(body.floors).toEqual([{ number: 2, name: '', branchId: null }]);
    expect((body.languages as { code: string }[]).map((l) => l.code)).toEqual(['uk', 'en']);
    expect(JSON.stringify(body)).not.toMatch(/consent|organizationId/);
    expect(floorId).toBeTruthy();
  });
});

describe('public page', () => {
  it('has exactly one CSP with the clinic sites and no X-Frame-Options', async () => {
    const key = await create({ allowedOrigins: ['clinic.com.ua', '*.clinic.org.ua'] });
    const res = await page(`${key.publicKey}?zone=all&lang=<script>&theme=dark`);
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe(SHELL);
    expect(res.headers['content-type']).toContain('text/html');
    const csp = res.headers['content-security-policy'] as string;
    expect(csp).toMatch(/^default-src 'none'; /);
    expect(csp).toMatch(/frame-ancestors https:\/\/clinic\.com\.ua https:\/\/\*\.clinic\.org\.ua$/);
    expect(res.headers['x-frame-options']).toBeUndefined();
    expect(res.headers['cache-control']).toBe('no-cache');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-robots-tag']).toBe('noindex');
    expect(res.headers['cross-origin-resource-policy']).toBe('cross-origin');
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('an empty list means nobody may frame it', async () => {
    const key = await create({ allowedOrigins: [] });
    const res = await page(key.publicKey);
    expect(res.headers['content-security-policy']).toMatch(/frame-ancestors 'none'$/);
  });

  it('unknown, revoked and malformed keys answer identically, framed by nobody', async () => {
    const key = await create();
    await k.call('DELETE', `${KEYS}/${key.id}`, 'admin');
    const look = async (x: string) => {
      const p = await page(x);
      const d = await data(x);
      return [
        p.statusCode,
        p.body,
        p.headers['content-security-policy'],
        d.statusCode,
        d.body,
        d.headers['cache-control'],
      ];
    };
    const expected = await look(UNKNOWN);
    expect([expected[0], expected[3]]).toEqual([404, 404]);
    expect(expected[2]).toContain("frame-ancestors 'none'");
    expect(await look(key.publicKey)).toEqual(expected);
    expect(await look('wk_short')).toEqual(expected);
    expect(await look('..%2f..%2fetc')).toEqual(expected);
  });

  it('every other path keeps DENY and its own policy', async () => {
    for (const url of ['/api/health', '/api/widget-keys', '/', '/widget.js']) {
      const res = await get(url);
      expect(res.headers['content-security-policy'], url).toContain("frame-ancestors 'none'");
      expect(res.headers['x-frame-options'], url).toBeDefined();
    }
    const stray = await get('/widget/a/b');
    expect(stray.headers['content-security-policy']).toContain("frame-ancestors 'none'");
  });
});

describe('public data', () => {
  it('carries the brand colour of the clinic only as a strict #rrggbb', async () => {
    const key = await create();
    const colour = async (brandColor: string | null) => {
      await k.db.organization.update({ where: { id: k.ids.org }, data: { brandColor } });
      k.app.changes.versions.bump(k.ids.org);
      return (await data(key.publicKey)).json() as WidgetData;
    };
    expect((await colour('#1a7f37')).brandColor).toBe('#1a7f37');
    // The database refuses anything else; without a colour the field is absent.
    expect(await colour(null)).not.toHaveProperty('brandColor');
  });

  it('carries only the public fields, no note, no ids', async () => {
    const floorId = await k.floor(1);
    const d = await doctor(floorId);
    const key = await create();
    const res = await data(key.publicKey);
    expect(res.headers['cache-control']).toBe('public, max-age=60');
    expect(res.headers['x-robots-tag']).toBe('noindex');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
    const body = res.json() as WidgetData;
    expect(widgetDataSchema.parse(body)).toEqual(body);
    expect(body.strings).not.toHaveProperty('noHours');
    expect(Object.keys(body).sort()).toEqual(
      ['floors', 'lang', 'organization', 'stale', 'strings', 'updated'].sort(),
    );
    expect(body.floors).toEqual([
      {
        number: 1,
        name: '',
        doctors: [
          {
            spec: 'Терапевт',
            name: 'Щербина Юлія',
            cabinet: '12',
            hours: ['08:00–14:00', '', '', '', ''],
            off: false,
          },
        ],
      },
    ]);
    expect(body.organization).toBe('wdg clinic');
    expect(body.updated).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    for (const secret of ['СЕКРЕТНА', d.id, floorId, k.ids.org]) {
      expect(res.body).not.toContain(secret);
    }
  });

  it('zone narrows; isOff and empty hours mean no appointments', async () => {
    const one = await k.floor(1);
    const two = await k.floor(2);
    await doctor(one, { name: 'Перший', isOff: true });
    await doctor(two, { name: 'Другий', hours: ['', '', '', '', ''] });
    await doctor(null, { name: 'Без поверху' });
    const key = await create();
    const all = await json(key.publicKey);
    expect(all.floors.map((f) => f.number)).toEqual([1, 2, null]);
    expect(all.floors[0]!.doctors[0]).toMatchObject({ off: true, hours: ['', '', '', '', ''] });
    expect(all.floors[1]!.doctors[0]!.off).toBe(true);
    expect(names(await json(key.publicKey, '?zone=2'))).toEqual(['Другий']);
    expect(names(await json(key.publicKey, '?zone=9'))).toEqual([]);
    expect(names(await json(key.publicKey, '?zone=junk'))).toHaveLength(3);
  });

  it('language: an enabled one with its translations, else Ukrainian', async () => {
    const floorId = await k.floor(1);
    await doctor(floorId, { translations: { en: { name: 'Shcherbyna Yuliia' } } });
    await k.db.language.create({
      data: { organizationId: k.ids.org, code: 'de', name: 'Deutsch', enabled: false },
    });
    const key = await create();
    const en = await json(key.publicKey, '?lang=en');
    expect([en.lang, names(en)[0], en.floors[0]!.doctors[0]!.spec]).toEqual([
      'en',
      'Shcherbyna Yuliia',
      'Терапевт',
    ]);
    expect(en.strings.day1).toBe('Mon');
    for (const q of ['?lang=de', '?lang=fr', '?lang=%3Cx%3E', '']) {
      const uk = await json(key.publicKey, q);
      expect([uk.lang, uk.strings.day1, names(uk)[0]], q).toEqual(['uk', 'Пн', 'Щербина Юлія']);
    }
  });

  it('a key of a branch shows that branch only; zone cannot widen it; uncovered = unavailable', async () => {
    const mk = (name: string, at: number) =>
      k.db.branch.create({
        data: { organizationId: k.ids.org, name, createdAt: new Date(at) },
      });
    const first = await mk('A', 1);
    const second = await mk('B', 2);
    const f1 = await k.floor(1);
    const f2 = await k.floor(2);
    await k.db.floor.update({ where: { id: f2 }, data: { branchId: second.id } });
    await doctor(f1, { name: 'Старий' });
    await doctor(f2, { name: 'Новий', branchId: second.id });
    const a = await create({ branchId: first.id });
    const b = await create({ branchId: second.id });
    const all = await create();
    expect(names(await json(a.publicKey))).toEqual(['Старий']);
    expect(names(await json(b.publicKey))).toEqual(['Новий']);
    expect(names(await json(b.publicKey, '?zone=1'))).toEqual([]);
    expect(names(await json(all.publicKey))).toEqual(['Старий', 'Новий']);
    await grant('active', { branchIds: [first.id] });
    expect(names(await json(all.publicKey))).toEqual(['Старий']);
    expect((await data(b.publicKey)).statusCode).toBe(404);
  });

  it.each([
    ['trial', 200, false],
    ['active', 200, false],
    ['past_due', 200, false],
    ['suspended', 200, true],
    ['closed', 404, false],
    ['none', 404, false],
  ] as const)('access %s: data %s, stale %s', async (status, code, stale) => {
    await doctor(await k.floor(1));
    const key = await create();
    await json(key.publicKey); // cached while active
    await grant(status);
    const res = await data(key.publicKey);
    expect(res.statusCode).toBe(code);
    if (code === 200) expect((res.json() as WidgetData).stale).toBe(stale);
    else expect(res.body).not.toContain('Щербина');
    // The page stays framable by the clinic so that its visitors read a text, not a blank frame.
    const p = await page(key.publicKey);
    expect(p.statusCode).toBe(200);
    expect(p.headers['content-security-policy']).toContain('https://clinic.com.ua');
  });

  it('not started and option off: nothing leaves the server', async () => {
    await doctor(await k.floor(1));
    const key = await create();
    await grant('active', { startsIn: DAY });
    expect((await data(key.publicKey)).statusCode).toBe(404);
    await grant('active', { options: ['queue', 'api'] });
    expect((await data(key.publicKey)).statusCode).toBe(404);
  });

  it('a deleted organization answers nothing', async () => {
    const key = await create();
    await k.db.organization.update({ where: { id: k.ids.org }, data: { deletedAt: new Date() } });
    try {
      k.clock.advance(61_000);
      expect((await data(key.publicKey)).statusCode).toBe(404);
    } finally {
      await k.db.organization.update({ where: { id: k.ids.org }, data: { deletedAt: null } });
    }
  });

  it('is cached for 60 s and dropped by a change through the cabinet', async () => {
    const floorId = await k.floor(1);
    const d = await doctor(floorId);
    const key = await create();
    expect((await json(key.publicKey)).floors[0]!.doctors[0]!.cabinet).toBe('12');
    // A write that bypasses the tenant hook is seen only after the TTL.
    await k.db.doctor.update({ where: { id: d.id }, data: { cabinet: '13' } });
    expect((await json(key.publicKey)).floors[0]!.doctors[0]!.cabinet).toBe('12');
    k.clock.advance(61_000);
    expect((await json(key.publicKey)).floors[0]!.doctors[0]!.cabinet).toBe('13');
    const res = await k.call('PATCH', `/api/doctors/${d.id}`, 'admin', { cabinet: '14' });
    expect(res.statusCode, res.body).toBe(200);
    expect((await json(key.publicKey)).floors[0]!.doctors[0]!.cabinet).toBe('14');
  });

  it('remembers the last visit, at most once per 10 minutes', async () => {
    const key = await create();
    const seen = async () =>
      (await k.db.widgetKey.findUnique({ where: { id: key.id } }))!.lastSeenAt?.getTime();
    const t0 = k.clock.now();
    await json(key.publicKey);
    await expect.poll(seen).toBe(t0);
    k.clock.advance(5 * 60_000);
    await json(key.publicKey);
    expect(await seen()).toBe(t0);
    k.clock.advance(6 * 60_000);
    await json(key.publicKey);
    await expect.poll(seen).toBe(k.clock.now());
  });
});

describe('limits', () => {
  it('60 per minute and address on page and data together, with Retry-After', async () => {
    const key = await create();
    for (let i = 0; i < 30; i++) {
      expect((await page(key.publicKey, '198.51.100.1')).statusCode).toBe(200);
      expect((await data(key.publicKey, '', '198.51.100.1')).statusCode).toBe(200);
    }
    const over = await data(key.publicKey, '', '198.51.100.1');
    expect([over.statusCode, errCode(over)]).toEqual([429, 'too_many_requests']);
    expect(Number(over.headers['retry-after'])).toBeGreaterThan(0);
    expect((await page(key.publicKey, '198.51.100.1')).statusCode).toBe(429);
    expect((await data(key.publicKey, '', '198.51.100.2')).statusCode).toBe(200);
  });

  it('cached answers do not spend the key limit: many addresses cannot switch a widget off', async () => {
    const key = await create();
    for (let i = 0; i < 360; i++) {
      expect((await data(key.publicKey, '', `203.0.113.${i % 10}`)).statusCode).toBe(200);
    }
    expect((await data(key.publicKey, '', '203.0.113.200')).statusCode).toBe(200);
  });

  it('300 builds per minute and key', async () => {
    const key = await create();
    for (let i = 0; i < 300; i++) {
      k.app.changes.versions.bump(k.ids.org);
      expect((await data(key.publicKey, '', `203.0.113.${i % 10}`)).statusCode).toBe(200);
    }
    k.app.changes.versions.bump(k.ids.org);
    const over = await data(key.publicKey, '', '203.0.113.200');
    expect([over.statusCode, errCode(over)]).toEqual([429, 'too_many_requests']);
  });

  it('made-up languages and floors share one cache entry each', async () => {
    await doctor(await k.floor(1));
    const key = await create();
    for (let i = 0; i < 320; i++) {
      const res = await data(
        key.publicKey,
        `?zone=${100 + i}&lang=q${i % 9}`,
        `203.0.113.${i % 8}`,
      );
      expect(res.statusCode, String(i)).toBe(200);
      expect((res.json() as WidgetData).floors).toEqual([]);
    }
    expect((await json(key.publicKey, '?lang=zz')).lang).toBe('uk');
  });

  it('30 different unknown keys per address, then the address is refused', async () => {
    const key = await create();
    const guess = (i: number) => `wk_${String(i).padStart(22, 'g')}`;
    for (let i = 0; i < 30; i++) {
      expect((await data(guess(i), '', '198.51.100.9')).statusCode).toBe(404);
    }
    expect((await data(guess(31), '', '198.51.100.9')).statusCode).toBe(429);
    expect((await data(key.publicKey, '', '198.51.100.9')).statusCode).toBe(429);
    expect((await data(key.publicKey, '', '198.51.100.10')).statusCode).toBe(200);
    k.clock.advance(61_000);
    expect((await data(key.publicKey, '', '198.51.100.9')).statusCode).toBe(200);
  });
});
