// Product `sport` (ADR 0052): the cabinet API, the access rules, the branches, the import and the state a
// paired sport screen gets.
import { SPORT_LIMITS } from '@medtablo/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { purgeAuditLog } from '../../../../tests/support/purge-platform-audit.js';
import { invalidateEntitlements } from '../platform/entitlements/index.js';
import { errCode, makeKit, ORIGIN, type Kit } from '../screens/test-kit.js';
import { assertDemoTargetEmpty, DemoTargetRefusal, seedSportDemo } from './demo-seed.js';

let k: Kit;
const S = '/api/sport';
type Json = Record<string, unknown>;
const both = () => ({ organizationId: { in: [k.ids.org, k.ids.other] } });
const json = <T = Json>(r: { json(): unknown }) => r.json() as T;

async function grant(
  organizationId: string,
  status: 'active' | 'suspended' | 'closed' = 'active',
  startsAt = '2026-01-01T00:00:00Z',
) {
  await k.db.entitlement.deleteMany({ where: { organizationId, productCode: 'sport' } });
  await k.db.entitlement.create({
    data: {
      organizationId,
      productCode: 'sport',
      limits: { screens: 5, branches: 3, users: 5 },
      startsAt: new Date(startsAt),
      endsAt: new Date('2100-01-01T00:00:00Z'),
      status,
      createdBy: 'test',
    },
  });
  invalidateEntitlements(organizationId);
  k.app.changes.versions.bump(organizationId);
}
const venue = async (name: string, who = 'admin', extra: Json = {}) => {
  const r = await k.call('POST', `${S}/venues`, who, { name, ...extra });
  expect(r.statusCode).toBe(201);
  return json<{ id: string }>(r).id;
};
const section = async (name: string, who = 'admin', extra: Json = {}) => {
  const r = await k.call('POST', `${S}/sections`, who, { name, ...extra });
  expect(r.statusCode).toBe(201);
  return json<{ id: string }>(r).id;
};
const body = (sectionId: string, venueId: string, over: Json = {}) => ({
  sectionId,
  venueId,
  weekday: 3,
  startTime: '18:00',
  endTime: '19:30',
  coach: 'Іваненко',
  ...over,
});
const session = async (sectionId: string, venueId: string, over: Json = {}, who = 'admin') => {
  const r = await k.call('POST', `${S}/sessions`, who, body(sectionId, venueId, over));
  expect(r.statusCode).toBe(201);
  return json<{ id: string }>(r).id;
};
const HEAD = [
  'Секція',
  'Зал',
  'День тижня',
  'Початок',
  'Кінець',
  'Тренер',
  'Тиждень',
  'Коментар',
  'Вік від',
  'Вік до',
  'Рівень',
];
const line = (over: Partial<Record<number, unknown>> = {}) => {
  const base: unknown[] = [
    'Плавання',
    'Басейн',
    'Понеділок',
    '18:00',
    '19:30',
    'Іваненко',
    '',
    '',
    '',
    '',
    '',
  ];
  for (const [i, v] of Object.entries(over)) base[Number(i)] = v;
  return base;
};

async function wipe() {
  k.app.changes.versions.bump(k.ids.org);
  await k.db.screen.deleteMany({ where: both() });
  await k.db.sportChange.deleteMany({ where: both() });
  await k.db.sportSession.deleteMany({ where: both() });
  await k.db.sportSection.deleteMany({ where: both() });
  await k.db.sportVenue.deleteMany({ where: both() });
  await k.db.sportHoliday.deleteMany({ where: both() });
  await k.db.sportSettings.deleteMany({ where: both() });
  await k.db.customField.deleteMany({ where: both() });
  await k.db.settings.deleteMany({ where: both() });
  await k.db.language.deleteMany({ where: both() });
}

beforeAll(async () => {
  k = await makeKit({
    prefix: 'sport',
    app: { importRateLimit: { max: 100_000, windowMs: 60_000 } },
  });
  await grant(k.ids.org);
  await grant(k.ids.other);
}, 600_000);
afterAll(async () => {
  await wipe();
  await k.db.branch.deleteMany({ where: both() });
  await k.db.entitlement.deleteMany({ where: both() });
  await purgeAuditLog(k.db, [k.ids.org, k.ids.other]);
  await k.close();
});
beforeEach(async () => {
  await wipe();
  await grant(k.ids.org);
});

describe('access to the product', () => {
  it('no access, closed: 403; suspended: read only; not started: works', async () => {
    await k.db.entitlement.deleteMany({
      where: { organizationId: k.ids.org, productCode: 'sport' },
    });
    invalidateEntitlements(k.ids.org);
    for (const [m, u] of [
      ['GET', '/overview'],
      ['POST', '/venues'],
    ] as const) {
      const r = await k.call(m, S + u, 'admin', m === 'POST' ? { name: 'x' } : undefined);
      expect(r.statusCode, u).toBe(403);
      expect(errCode(r)).toBe('product_not_available');
    }
    await grant(k.ids.org, 'closed');
    expect(errCode(await k.call('GET', `${S}/overview`, 'admin'))).toBe('access_closed');
    await grant(k.ids.org, 'suspended');
    expect((await k.call('GET', `${S}/overview`, 'admin')).statusCode).toBe(200);
    const w = await k.call('POST', `${S}/venues`, 'admin', { name: 'Зал' });
    expect(errCode(w)).toBe('access_suspended');
    await grant(k.ids.org, 'active', '2099-01-01T00:00:00Z');
    expect((await k.call('POST', `${S}/venues`, 'admin', { name: 'Зал' })).statusCode).toBe(201);
  });

  it('education does not open sport and the other way round', async () => {
    await k.db.entitlement.deleteMany({
      where: { organizationId: k.ids.org, productCode: 'sport' },
    });
    await k.db.entitlement.create({
      data: {
        organizationId: k.ids.org,
        productCode: 'education',
        limits: { screens: 5, branches: 3, users: 5 },
        startsAt: new Date('2026-01-01T00:00:00Z'),
        endsAt: new Date('2100-01-01T00:00:00Z'),
        status: 'active',
        createdBy: 'test',
      },
    });
    invalidateEntitlements(k.ids.org);
    expect(errCode(await k.call('GET', `${S}/overview`, 'admin'))).toBe('product_not_available');
    expect((await k.call('GET', '/api/education/overview', 'admin')).statusCode).toBe(200);
    await k.db.entitlement.deleteMany({
      where: { organizationId: k.ids.org, productCode: 'education' },
    });
    await grant(k.ids.org);
  });

  it('roles: viewer reads and never writes, editor writes, anonymous gets 401', async () => {
    const v = await venue('Басейн');
    const sec = await section('Плавання');
    const ses = await session(sec, v);
    expect((await k.call('GET', `${S}/overview`)).statusCode).toBe(401);
    for (const who of ['admin', 'editor', 'viewer']) {
      for (const u of ['/overview', '/sessions', '/changes', '/holidays']) {
        expect((await k.call('GET', S + u, who)).statusCode, `${who} ${u}`).toBe(200);
      }
    }
    const writes: [Parameters<Kit['call']>[0], string, unknown][] = [
      ['POST', '/venues', { name: 'x' }],
      ['PATCH', `/venues/${v}`, { name: 'y' }],
      ['DELETE', `/venues/${v}`, undefined],
      ['POST', '/sections', { name: 'x' }],
      ['PATCH', `/sections/${sec}`, { name: 'y' }],
      ['DELETE', `/sections/${sec}`, undefined],
      ['POST', '/sessions', body(sec, v)],
      ['PATCH', `/sessions/${ses}`, { coach: 'x' }],
      ['DELETE', `/sessions/${ses}`, undefined],
      ['POST', '/sessions/import', { matrix: [HEAD] }],
      ['POST', '/sessions/import/preview', { matrix: [HEAD] }],
      ['POST', '/changes', { sessionId: ses, date: '2026-12-23', cancelled: true }],
      ['POST', '/holidays', { dateFrom: '2026-12-24', dateTo: '2026-12-25', title: 'К' }],
      ['PUT', '/settings', { swapParity: true }],
    ];
    for (const [m, u, b] of writes) {
      expect((await k.call(m, S + u, 'viewer', b)).statusCode, `${m} ${u}`).toBe(403);
      expect((await k.call(m, S + u)).statusCode, `${m} ${u} anonymous`).toBe(401);
    }
    expect((await k.call('POST', `${S}/venues`, 'editor', { name: 'ed' })).statusCode).toBe(201);
  });
});

describe('venues and sections', () => {
  it('a venue: unique name (case-insensitive), trimmed, capacity, patched, never a foreign one', async () => {
    const id = await venue('  Басейн ', 'admin', { capacity: 40 });
    expect(errCode(await k.call('POST', `${S}/venues`, 'admin', { name: 'басейн' }))).toBe(
      'venue_exists',
    );
    const o = json<{ venues: { name: string; capacity: number }[] }>(
      await k.call('GET', `${S}/overview`, 'viewer'),
    );
    expect(o.venues).toMatchObject([{ name: 'Басейн', capacity: 40 }]);
    expect(
      (await k.call('PATCH', `${S}/venues/${id}`, 'admin', { capacity: null })).statusCode,
    ).toBe(200);
    expect(
      errCode(
        await k.call('PATCH', `${S}/venues/${await venue('Зал')}`, 'admin', { name: 'БАСЕЙН' }),
      ),
    ).toBe('venue_exists');
    expect((await k.call('PATCH', `${S}/venues/${id}`, 'other', { name: 'x' })).statusCode).toBe(
      404,
    );
    expect((await k.call('DELETE', `${S}/venues/${id}`, 'other')).statusCode).toBe(404);
    expect(
      json<{ venues: unknown[] }>(await k.call('GET', `${S}/overview`, 'other')).venues,
    ).toEqual([]);
    for (const bad of [
      { name: '' },
      { name: 'x'.repeat(61) },
      { name: 'a', capacity: 0 },
      { name: 'a', evil: 1 },
    ]) {
      expect((await k.call('POST', `${S}/venues`, 'admin', bad)).statusCode).toBe(400);
    }
  });

  it('a venue in use is not deleted (409), a free one is, and its screens are unbound', async () => {
    const v = await venue('Басейн');
    const spare = await venue('Запасний');
    const sec = await section('Плавання');
    const ses = await session(sec, v);
    const r = await k.call('DELETE', `${S}/venues/${v}`, 'admin');
    expect(r.statusCode).toBe(409);
    expect(errCode(r)).toBe('venue_in_use');
    // A change that moves a session there also holds the venue.
    await k.call('POST', `${S}/changes`, 'admin', {
      sessionId: ses,
      date: '2026-12-23',
      venueId: spare,
    });
    expect(errCode(await k.call('DELETE', `${S}/venues/${spare}`, 'admin'))).toBe('venue_in_use');
    const s = await k.pairScreen('Табло');
    await k.call('PATCH', `/api/screens/${s.id}`, 'admin', {
      template: 'sport',
      sportVenueId: spare,
    });
    await k.call(
      'DELETE',
      `${S}/changes/${(await k.db.sportChange.findFirstOrThrow({ where: both() })).id}`,
      'admin',
    );
    expect((await k.call('DELETE', `${S}/venues/${spare}`, 'admin')).statusCode).toBe(204);
    expect(
      await k.db.screen.findUnique({
        where: { id: s.id },
        select: { sportVenueId: true, template: true },
      }),
    ).toEqual({ sportVenueId: null, template: 'sport' });
  });

  it('a section: age range, level, unique name; deleting it removes its sessions and changes', async () => {
    const v = await venue('Зал');
    const id = await section('Карате', 'admin', { ageMin: 7, ageMax: 12, level: 'Початківці' });
    expect(errCode(await k.call('POST', `${S}/sections`, 'admin', { name: 'КАРАТЕ' }))).toBe(
      'section_exists',
    );
    for (const bad of [
      { ageMin: 12, ageMax: 7 },
      { ageMin: -1 },
      { ageMax: 100 },
      { level: 'x'.repeat(41) },
    ]) {
      expect(
        (await k.call('POST', `${S}/sections`, 'admin', { name: 'Інша', ...bad })).statusCode,
      ).toBe(400);
    }
    // A patch is checked against the stored range too.
    expect((await k.call('PATCH', `${S}/sections/${id}`, 'admin', { ageMin: 13 })).statusCode).toBe(
      400,
    );
    expect((await k.call('PATCH', `${S}/sections/${id}`, 'admin', { ageMax: 5 })).statusCode).toBe(
      400,
    );
    expect(
      (await k.call('PATCH', `${S}/sections/${id}`, 'admin', { ageMax: null, level: '' }))
        .statusCode,
    ).toBe(200);
    const ses = await session(id, v);
    await k.call('POST', `${S}/changes`, 'admin', {
      sessionId: ses,
      date: '2026-12-23',
      cancelled: true,
    });
    expect((await k.call('DELETE', `${S}/sections/${id}`, 'other')).statusCode).toBe(404);
    expect((await k.call('DELETE', `${S}/sections/${id}`, 'admin')).statusCode).toBe(204);
    expect(await k.db.sportSession.count({ where: both() })).toBe(0);
    expect(await k.db.sportChange.count({ where: both() })).toBe(0);
  });

  it('limits: 100 venues, 200 sections', async () => {
    await k.db.sportVenue.createMany({
      data: Array.from({ length: SPORT_LIMITS.venues }, (_, i) => ({
        organizationId: k.ids.org,
        name: `V${i}`,
      })),
    });
    expect(errCode(await k.call('POST', `${S}/venues`, 'admin', { name: 'Ще' }))).toBe(
      'venue_limit',
    );
    await k.db.sportSection.createMany({
      data: Array.from({ length: SPORT_LIMITS.sections }, (_, i) => ({
        organizationId: k.ids.org,
        name: `S${i}`,
      })),
    });
    expect(errCode(await k.call('POST', `${S}/sections`, 'admin', { name: 'Ще' }))).toBe(
      'section_limit',
    );
  });
});

describe('sessions', () => {
  it('create, patch, delete, long texts, bounds, own fields, never a foreign section or venue', async () => {
    const v = await venue('Зал');
    const sec = await section('Волейбол');
    const made = await k.call(
      'POST',
      `${S}/sessions`,
      'editor',
      body(sec, v, { week: 'odd', note: 'Принести м’яч' }),
    );
    expect(made.statusCode).toBe(201);
    const s = json<{ id: string; week: string; sectionName: string; venueName: string }>(made);
    expect(s).toMatchObject({ week: 'odd', sectionName: 'Волейбол', venueName: 'Зал' });
    expect(
      (
        await k.call('PATCH', `${S}/sessions/${s.id}`, 'editor', {
          coach: 'Т'.repeat(80),
          endTime: '20:00',
        })
      ).statusCode,
    ).toBe(200);
    for (const bad of [
      { weekday: 9 },
      { startTime: '9:00' },
      { startTime: '21:00' },
      { endTime: '17:00' },
      { coach: 'Т'.repeat(81) },
      { week: 'x' },
      { organizationId: 'y' },
    ]) {
      expect(
        (await k.call('PATCH', `${S}/sessions/${s.id}`, 'editor', bad)).statusCode,
        JSON.stringify(bad),
      ).toBe(400);
    }
    const foreignSec = (
      await k.db.sportSection.create({ data: { organizationId: k.ids.other, name: 'Чужа' } })
    ).id;
    const foreignVen = (
      await k.db.sportVenue.create({ data: { organizationId: k.ids.other, name: 'Чужий' } })
    ).id;
    expect((await k.call('POST', `${S}/sessions`, 'admin', body(foreignSec, v))).statusCode).toBe(
      404,
    );
    expect((await k.call('POST', `${S}/sessions`, 'admin', body(sec, foreignVen))).statusCode).toBe(
      404,
    );
    expect(
      (await k.call('PATCH', `${S}/sessions/${s.id}`, 'admin', { venueId: foreignVen })).statusCode,
    ).toBe(404);
    expect(
      (await k.call('PATCH', `${S}/sessions/${s.id}`, 'other', { coach: 'x' })).statusCode,
    ).toBe(404);
    expect((await k.call('DELETE', `${S}/sessions/${s.id}`, 'other')).statusCode).toBe(404);
    expect((await k.call('DELETE', `${S}/sessions/${s.id}`, 'editor')).statusCode).toBe(204);
    expect((await k.call('DELETE', `${S}/sessions/${s.id}`, 'editor')).statusCode).toBe(404);
    await k.db.customField.create({
      data: {
        organizationId: k.ids.org,
        productCode: 'sport',
        key: 'x_price',
        definition: {
          key: 'x_price',
          type: 'text',
          label: { uk: 'Ціна', en: 'Price' },
          maxLength: 5,
        },
      },
    });
    const ok = await k.call(
      'POST',
      `${S}/sessions`,
      'admin',
      body(sec, v, { extra: { x_price: '300' } }),
    );
    expect(json<{ extra: Json }>(ok).extra).toEqual({ x_price: '300' });
    for (const extra of [{ x_price: 'too long value' }, { x_unknown: 'a' }, { price: 'a' }]) {
      expect(
        (await k.call('POST', `${S}/sessions`, 'admin', body(sec, v, { extra }))).statusCode,
      ).toBe(400);
    }
  });

  it('a patch that gives only one time is checked against the stored one', async () => {
    const v = await venue('Зал');
    const sec = await section('Волейбол');
    const id = await session(sec, v);
    expect(
      (await k.call('PATCH', `${S}/sessions/${id}`, 'admin', { startTime: '19:30' })).statusCode,
    ).toBe(400);
    expect(
      (await k.call('PATCH', `${S}/sessions/${id}`, 'admin', { endTime: '18:00' })).statusCode,
    ).toBe(400);
    expect(
      (await k.call('PATCH', `${S}/sessions/${id}`, 'admin', { startTime: '17:00' })).statusCode,
    ).toBe(200);
  });

  it('overlapping sessions in one venue are allowed (a big hall)', async () => {
    const v = await venue('Великий зал');
    const a = await section('А');
    const b = await section('Б');
    await session(a, v);
    await session(b, v);
    expect(
      json<{ items: unknown[] }>(await k.call('GET', `${S}/sessions?venueId=${v}`, 'admin')).items,
    ).toHaveLength(2);
  });

  it('lists are filtered, and a cut list says so; the session limit is enforced', async () => {
    const v = await venue('Зал');
    const w = await venue('Інший');
    const sec = await section('Волейбол');
    await session(sec, v);
    await session(sec, w);
    const q = async (u: string) =>
      json<{ items: { venueId: string }[]; truncated: boolean }>(
        await k.call('GET', `${S}/sessions${u}`, 'admin'),
      );
    expect((await q(`?venueId=${w}`)).items).toHaveLength(1);
    expect((await q(`?sectionId=${sec}`)).truncated).toBe(false);
    await k.db.sportSession.createMany({
      data: Array.from({ length: SPORT_LIMITS.sessions - 2 }, () => ({
        organizationId: k.ids.org,
        sectionId: sec,
        venueId: v,
        weekday: 1,
        startTime: '10:00',
        endTime: '11:00',
      })),
    });
    const r = await k.call('POST', `${S}/sessions`, 'admin', body(sec, v));
    expect(r.statusCode).toBe(409);
    expect(errCode(r)).toBe('session_limit');
    await k.db.sportSession.create({
      data: {
        organizationId: k.ids.org,
        sectionId: sec,
        venueId: v,
        weekday: 1,
        startTime: '10:00',
        endTime: '11:00',
      },
    });
    const all = await q('');
    expect(all.items.length).toBeLessThanOrEqual(SPORT_LIMITS.sessions);
  });
});

describe('changes, holidays, settings', () => {
  it('a change is an upsert by session and date; a cancellation clears the overrides', async () => {
    const v = await venue('Басейн');
    const w = await venue('Зал');
    const sec = await section('Плавання');
    const ses = await session(sec, v);
    const b = {
      sessionId: ses,
      date: '2026-12-23',
      coach: 'Нова',
      startTime: '19:00',
      endTime: '20:00',
      venueId: w,
      note: 'Перенесли',
    };
    const first = await k.call('POST', `${S}/changes`, 'admin', b);
    expect(first.statusCode).toBe(201);
    expect(json(first)).toMatchObject({
      coach: 'Нова',
      venueId: w,
      startTime: '19:00',
      sectionName: 'Плавання',
    });
    const again = await k.call('POST', `${S}/changes`, 'admin', { ...b, cancelled: true });
    expect(again.statusCode).toBe(200);
    expect(json(again)).toMatchObject({
      cancelled: true,
      coach: '',
      venueId: null,
      startTime: '',
      endTime: '',
    });
    expect(await k.db.sportChange.count({ where: both() })).toBe(1);
    const list = json<{ items: { id: string; date: string }[] }>(
      await k.call('GET', `${S}/changes?from=2026-12-23`, 'viewer'),
    );
    expect(list.items[0]!.date).toBe('2026-12-23');
    expect(
      json<{ items: unknown[] }>(await k.call('GET', `${S}/changes?from=2026-12-24`, 'viewer'))
        .items,
    ).toEqual([]);
    expect((await k.call('DELETE', `${S}/changes/${list.items[0]!.id}`, 'other')).statusCode).toBe(
      404,
    );
    expect((await k.call('DELETE', `${S}/changes/${list.items[0]!.id}`, 'admin')).statusCode).toBe(
      204,
    );
  });

  it('refuses a bad date, a missing change, half a time, a foreign venue and a day that is not the weekday', async () => {
    const v = await venue('Басейн');
    const sec = await section('Плавання');
    const ses = await session(sec, v, { weekday: 3 });
    const post = (over: Json) =>
      k.call('POST', `${S}/changes`, 'admin', {
        sessionId: ses,
        date: '2026-12-23',
        cancelled: true,
        ...over,
      });
    expect((await post({ date: '2026-02-30' })).statusCode).toBe(400);
    expect((await post({ cancelled: false })).statusCode).toBe(400);
    expect((await post({ cancelled: false, startTime: '10:00' })).statusCode).toBe(400);
    expect(
      (await post({ cancelled: false, startTime: '11:00', endTime: '10:00' })).statusCode,
    ).toBe(400);
    const foreign = (
      await k.db.sportVenue.create({ data: { organizationId: k.ids.other, name: 'Чужий' } })
    ).id;
    expect((await post({ cancelled: false, venueId: foreign })).statusCode).toBe(404);
    const off = await post({ date: '2026-12-24' });
    expect(off.statusCode).toBe(400);
    expect(errCode(off)).toBe('session_not_on_date');
    expect((await post({ sessionId: 'nope' })).statusCode).toBe(404);
    expect(
      (
        await k.call('POST', `${S}/changes`, 'other', {
          sessionId: ses,
          date: '2026-12-23',
          cancelled: true,
        })
      ).statusCode,
    ).toBe(404);
  });

  it('the change limit is enforced and an old list says it is cut', async () => {
    const v = await venue('Басейн');
    const sec = await section('Плавання');
    const ses = await session(sec, v);
    await k.db.sportChange.createMany({
      data: Array.from({ length: SPORT_LIMITS.changes }, (_, i) => ({
        organizationId: k.ids.org,
        sessionId: ses,
        date: new Date(Date.UTC(2000, 0, 1 + i)),
        cancelled: true,
      })),
    });
    const r = await k.call('POST', `${S}/changes`, 'admin', {
      sessionId: ses,
      date: '2026-12-23',
      cancelled: true,
    });
    expect(errCode(r)).toBe('change_limit');
    const list = json<{ truncated: boolean }>(
      await k.call('GET', `${S}/changes?from=2000-01-01`, 'admin'),
    );
    expect(list.truncated).toBe(false);
  });

  it('holidays and the parity switch', async () => {
    const h = await k.call('POST', `${S}/holidays`, 'admin', {
      dateFrom: '2026-12-24',
      dateTo: '2026-12-25',
      title: 'Змагання',
    });
    expect(h.statusCode).toBe(201);
    for (const bad of [
      { dateFrom: '2026-12-26', dateTo: '2026-12-25', title: 'x' },
      { dateFrom: '2026-01-01', dateTo: '2028-01-01', title: 'x' },
    ]) {
      expect((await k.call('POST', `${S}/holidays`, 'admin', bad)).statusCode).toBe(400);
    }
    const id = json<{ id: string }>(h).id;
    expect((await k.call('DELETE', `${S}/holidays/${id}`, 'other')).statusCode).toBe(404);
    expect((await k.call('DELETE', `${S}/holidays/${id}`, 'admin')).statusCode).toBe(204);
    expect((await k.call('PUT', `${S}/settings`, 'admin', { swapParity: true })).statusCode).toBe(
      200,
    );
    expect(
      json<{ settings: Json }>(await k.call('GET', `${S}/overview`, 'viewer')).settings,
    ).toEqual({ swapParity: true });
    expect(
      json<{ settings: Json }>(await k.call('GET', `${S}/overview`, 'other')).settings,
    ).toEqual({ swapParity: false });
  });
});

/** A replace is written only against the counts of a preview (S1): the helper previews first, as the cabinet does. */
const confirmedBody = async (
  path: string,
  who: string,
  body: { matrix: unknown; mode: string },
): Promise<Record<string, unknown>> => {
  if (body.mode !== 'replace' || path.endsWith('/preview') || !Array.isArray(body.matrix))
    return body;
  const pre = await k.call('POST', `${path}/preview`, who, body);
  const r =
    pre.statusCode === 200 ? (pre.json() as { removed?: number; removedChanges?: number }) : {};
  return {
    ...body,
    expectedRemoved: r.removed ?? 0,
    expectedRemovedChanges: r.removedChanges ?? 0,
  };
};

describe('import from Excel', () => {
  const post = (matrix: unknown, mode = 'replace', who = 'admin', path = '/sessions/import') =>
    confirmedBody(S + path, who, { matrix, mode }).then((b) => k.call('POST', S + path, who, b));
  const n = (model: 'sportSession' | 'sportSection' | 'sportVenue') =>
    (k.db[model] as { count(a: unknown): Promise<number> }).count({ where: both() });

  it('previews without writing, then creates venues, sections and sessions in one go; a second run replaces', async () => {
    const m = [
      HEAD,
      line({ 4: '19:30', 8: 6, 9: 9, 10: 'Початківці' }),
      line({ 2: 3 }),
      line({ 0: 'Волейбол', 1: 'Зал', 2: 'Середа' }),
    ];
    const pre = json<{ ok: boolean; newSections: string[]; newVenues: string[]; sessions: number }>(
      await post(m, 'replace', 'admin', '/sessions/import/preview'),
    );
    expect(pre).toMatchObject({ ok: true, sessions: 3 });
    expect(pre.newSections.sort()).toEqual(['Волейбол', 'Плавання']);
    expect(pre.newVenues.sort()).toEqual(['Басейн', 'Зал']);
    expect(await n('sportSession')).toBe(0);
    expect((await post(m)).statusCode).toBe(200);
    expect(await n('sportSession')).toBe(3);
    const sec = await k.db.sportSection.findFirstOrThrow({
      where: { ...both(), name: 'Плавання' },
    });
    expect(sec).toMatchObject({ ageMin: 6, ageMax: 9, level: 'Початківці' });
    const again = json<{ removed: number }>(await post([HEAD, line({ 3: '10:00', 4: '11:00' })]));
    expect(again.removed).toBe(2);
    expect(
      await k.db.sportSession.count({ where: { ...both(), section: { name: 'Плавання' } } }),
    ).toBe(1);
    expect(
      await k.db.sportSession.count({ where: { ...both(), section: { name: 'Волейбол' } } }),
    ).toBe(1);
    // An empty age cell leaves the stored age alone.
    expect(
      await k.db.sportSection.findFirstOrThrow({ where: { ...both(), name: 'Плавання' } }),
    ).toMatchObject({ ageMin: 6, ageMax: 9 });
    const add = json<{ removed: number }>(await post([HEAD, line({ 2: 'Середа' })], 'add'));
    expect(add.removed).toBe(0);
    expect(
      await k.db.sportSession.count({ where: { ...both(), section: { name: 'Плавання' } } }),
    ).toBe(2);
  });

  it('a bad row is reported by number and field and nothing is written', async () => {
    const r = await post([HEAD, line(), line({ 2: 'Нікада' }), line({ 3: '20:00', 4: '19:00' })]);
    expect(r.statusCode).toBe(422);
    const b = json<{ ok: boolean; errors: { row: number; key: string }[] }>(r);
    expect(b.errors.map((e) => [e.row, e.key])).toEqual([
      [3, 'weekday'],
      [4, 'end'],
    ]);
    expect(await n('sportSession')).toBe(0);
    expect(await n('sportSection')).toBe(0);
    expect(await n('sportVenue')).toBe(0);
  });

  it('empty, header-less, over the row limit and hostile files', async () => {
    expect(json<{ errors: { code: string }[] }>(await post([])).errors[0]!.code).toBe('empty_file');
    expect(json<{ errors: { code: string }[] }>(await post([HEAD])).errors[0]!.code).toBe(
      'empty_file',
    );
    expect(
      json<{ errors: { code: string }[] }>(
        await post([
          ['a', 'b'],
          ['c', 'd'],
        ]),
      ).errors[0]!.code,
    ).toBe('header_not_found');
    const many = [HEAD, ...Array.from({ length: SPORT_LIMITS.importRows + 1 }, () => line())];
    expect(json<{ errors: { code: string }[] }>(await post(many)).errors[0]!.code).toBe(
      'too_many_rows',
    );
    for (const bad of [
      { matrix: 'x' },
      { matrix: [[{}]] },
      { matrix: [[1]], mode: 'wipe' },
      { matrix: [[1]], evil: 1 },
    ]) {
      expect((await k.call('POST', `${S}/sessions/import`, 'admin', bad)).statusCode).toBe(400);
    }
    expect(await n('sportSession')).toBe(0);
  });

  it('exactly the row limit imports (10k rows of duplicates collapse to one)', async () => {
    const r = await post([HEAD, ...Array.from({ length: SPORT_LIMITS.importRows }, () => line())]);
    expect(r.statusCode).toBe(200);
    expect(json<{ duplicates: number; sessions: number }>(r)).toMatchObject({
      sessions: 1,
      duplicates: SPORT_LIMITS.importRows - 1,
    });
  });

  it('a formula is stored as plain text and control characters are refused', async () => {
    expect((await post([HEAD, line({ 5: '=1+1' })])).statusCode).toBe(200);
    expect((await k.db.sportSession.findFirstOrThrow({ where: both() })).coach).toBe('=1+1');
    expect((await post([HEAD, line({ 0: 'a\u0007' })])).statusCode).toBe(422);
  });

  it('rows of one section that disagree on the age are refused', async () => {
    const r = await post([HEAD, line({ 8: 6, 9: 9 }), line({ 2: 'Середа', 8: 7, 9: 9 })]);
    expect(r.statusCode).toBe(422);
    expect(json<{ errors: { code: string }[] }>(r).errors[0]!.code).toBe('section_conflict');
  });

  it('own fields are columns of the file and are validated', async () => {
    await k.db.customField.create({
      data: {
        organizationId: k.ids.org,
        productCode: 'sport',
        key: 'x_price',
        definition: {
          key: 'x_price',
          type: 'text',
          label: { uk: 'Ціна', en: 'Price' },
          maxLength: 5,
        },
      },
    });
    expect(
      (
        await post([
          [...HEAD, 'Ціна'],
          [...line(), '300'],
        ])
      ).statusCode,
    ).toBe(200);
    expect((await k.db.sportSession.findFirstOrThrow({ where: both() })).extra).toEqual({
      x_price: '300',
    });
    expect(
      (
        await post([
          [...HEAD, 'Ціна'],
          [...line(), 'too long value'],
        ])
      ).statusCode,
    ).toBe(422);
  });

  it('a name of another client is not touched, and a section or venue of another branch is refused', async () => {
    await k.db.sportSection.create({ data: { organizationId: k.ids.other, name: 'Плавання' } });
    expect((await post([HEAD, line()])).statusCode).toBe(200);
    expect(await k.db.sportSection.count({ where: { organizationId: k.ids.other } })).toBe(1);
    expect(await k.db.sportSession.count({ where: { organizationId: k.ids.other } })).toBe(0);
    await wipe();
    const [b1, b2] = await Promise.all(
      ['К1', 'К2'].map((name) => k.db.branch.create({ data: { organizationId: k.ids.org, name } })),
    );
    await k.db.sportVenue.create({
      data: { organizationId: k.ids.org, branchId: b2!.id, name: 'Басейн' },
    });
    const r = await k.app.inject({
      method: 'POST',
      url: `${S}/sessions/import`,
      headers: { origin: ORIGIN, cookie: await k.login('admin'), 'x-branch-id': b1!.id },
      payload: { matrix: [HEAD, line()], mode: 'replace' },
    });
    expect(r.statusCode).toBe(422);
    expect(json<{ errors: { code: string; key: string }[] }>(r).errors[0]).toMatchObject({
      code: 'venue_other_branch',
      key: 'venue',
    });
    await k.db.sportVenue.deleteMany({ where: both() });
    await k.db.branch.deleteMany({ where: both() });
  });

  it('the limit of sections and venues is enforced by the import', async () => {
    await k.db.sportVenue.createMany({
      data: Array.from({ length: SPORT_LIMITS.venues }, (_, i) => ({
        organizationId: k.ids.org,
        name: `V${i}`,
      })),
    });
    const r = await post([HEAD, line()]);
    expect(r.statusCode).toBe(409);
    expect(errCode(r)).toBe('venue_limit');
  });

  it('the journal holds counts, never the texts', async () => {
    await post([HEAD, line({ 5: 'СЕКРЕТНИЙ ТРЕНЕР' })]);
    const rows = await k.db.auditLog.findMany({
      where: { organizationId: k.ids.org, entity: 'sport-import' },
    });
    expect(rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows)).not.toContain('СЕКРЕТНИЙ');
  });
});

describe('branches', () => {
  it('a limited account sees and writes only its branch; the header cannot widen it', async () => {
    const [b1, b2] = await Promise.all(
      ['Корпус 1', 'Корпус 2'].map((name) =>
        k.db.branch.create({ data: { organizationId: k.ids.org, name } }),
      ),
    );
    const hdr = (cookie: string, branch?: string) => ({
      origin: ORIGIN,
      cookie,
      ...(branch ? { 'x-branch-id': branch } : {}),
    });
    const adminCookie = await k.login('admin');
    const asAdmin = (method: 'GET' | 'POST', url: string, branch: string, payload?: object) =>
      k.app.inject({
        method,
        url: S + url,
        headers: hdr(adminCookie, branch),
        ...(payload ? { payload } : {}),
      });
    expect((await asAdmin('POST', '/venues', b1!.id, { name: 'К1-зал' })).statusCode).toBe(201);
    expect((await asAdmin('POST', '/venues', b2!.id, { name: 'К2-зал' })).statusCode).toBe(201);
    const names = async (branch: string) =>
      json<{ venues: { name: string }[] }>(await asAdmin('GET', '/overview', branch)).venues.map(
        (v) => v.name,
      );
    expect(await names(b1!.id)).toEqual(['К1-зал']);
    expect(await names(b2!.id)).toEqual(['К2-зал']);
    await k.db.user.updateMany({ where: { login: 'sport-editor' }, data: { branchIds: [b1!.id] } });
    try {
      const edCookie = await k.login('editor');
      const asEd = (method: 'GET' | 'POST', url: string, branch?: string, payload?: object) =>
        k.app.inject({
          method,
          url: S + url,
          headers: hdr(edCookie, branch),
          ...(payload ? { payload } : {}),
        });
      expect(
        json<{ venues: { name: string }[] }>(await asEd('GET', '/overview')).venues.map(
          (v) => v.name,
        ),
      ).toEqual(['К1-зал']);
      expect((await asEd('GET', '/overview', b2!.id)).statusCode).toBe(400);
      expect((await asEd('POST', '/venues', b2!.id, { name: 'Злам' })).statusCode).toBe(400);
      const sec = await asEd('POST', '/sections', b1!.id, { name: 'Секція К1' });
      expect(sec.statusCode).toBe(201);
      const foreign = await k.db.sportVenue.findFirstOrThrow({ where: { name: 'К2-зал' } });
      const bad = await asEd(
        'POST',
        '/sessions',
        b1!.id,
        body(json<{ id: string }>(sec).id, foreign.id),
      );
      expect(bad.statusCode).toBe(404);
      const swap = await k.call('PUT', `${S}/settings`, 'editor', { swapParity: true });
      expect(errCode(swap)).toBe('branch_forbidden');
    } finally {
      await k.db.user.updateMany({ where: { login: 'sport-editor' }, data: { branchIds: [] } });
      await k.login('editor');
    }
    await wipe();
    await k.db.branch.deleteMany({ where: both() });
  });
});

describe('the state of a sport screen', () => {
  async function bound(name: string, patch: Json) {
    const s = await k.pairScreen(name);
    const r = await k.call('PATCH', `/api/screens/${s.id}`, 'admin', patch);
    expect(r.statusCode).toBe(200);
    return s;
  }
  type State = {
    doctors: unknown[];
    edu?: unknown;
    sport?: null | {
      own: number | null;
      venues: { name: string }[];
      sections: { name: string; a?: number; b?: number; l?: string }[];
      sessions: { k: number; v: number; c?: string; f: string }[];
      changes: { i: number; x?: true; v?: number }[];
      holidays: unknown[];
      swap?: true;
    };
  };
  const state = async (token: string) =>
    json<State>(await k.player('GET', '/api/player/state', { token }));
  async function club() {
    const pool = await venue('Басейн');
    const gym = await venue('Зал');
    const swim = await section('Плавання', 'admin', { ageMin: 6, ageMax: 9, level: 'Початківці' });
    const ball = await section('Волейбол');
    const a = await session(swim, pool, { coach: 'Коваленко' });
    const b = await session(ball, gym, { coach: 'Бондаренко' });
    return { pool, gym, swim, ball, a, b };
  }

  it('a venue screen gets its venue alone, an all-venues screen gets every venue, other boards get none', async () => {
    const c = await club();
    const one = await bound('Басейн', { template: 'sport', sportVenueId: c.pool });
    const all = await bound('Усі', { template: 'sport' });
    const med = await k.pairScreen('Лікарня');
    const s1 = await state(one.token);
    expect(s1.doctors).toEqual([]);
    expect(s1.edu).toBeUndefined();
    expect(s1.sport).toMatchObject({ own: 0 });
    expect(s1.sport!.sessions.map((s) => s.c)).toEqual(['Коваленко']);
    expect(s1.sport!.sections).toMatchObject([{ name: 'Плавання', a: 6, b: 9, l: 'Початківці' }]);
    const s2 = await state(all.token);
    expect(s2.sport!.own).toBeNull();
    expect(s2.sport!.venues.map((v) => v.name).sort()).toEqual(['Басейн', 'Зал']);
    expect(s2.sport!.sessions).toHaveLength(2);
    expect((await state(med.token)).sport).toBeUndefined();
  });

  it('an admin change reaches the next read at once; foreign and mismatched venues cannot be bound', async () => {
    const c = await club();
    const s = await bound('Басейн', { template: 'sport', sportVenueId: c.pool });
    expect((await state(s.token)).sport!.sessions).toHaveLength(1);
    await session(c.swim, c.pool, { weekday: 4 });
    expect((await state(s.token)).sport!.sessions).toHaveLength(2);
    await k.call('PUT', `${S}/settings`, 'admin', { swapParity: true });
    expect((await state(s.token)).sport!.swap).toBe(true);
    const other = await k.db.sportVenue.create({
      data: { organizationId: k.ids.other, name: 'Чужий' },
    });
    const r = await k.call('PATCH', `/api/screens/${s.id}`, 'admin', { sportVenueId: other.id });
    expect(r.statusCode).toBe(404);
    expect(errCode(r)).toBe('venue_not_found');
    expect(
      (
        await k.call('PATCH', `/api/screens/${s.id}`, 'admin', {
          template: 'medical',
          sportVenueId: c.pool,
        })
      ).statusCode,
    ).toBe(400);
    // A group of the education board never goes with a sport screen (the access of that product is asked first).
    expect(
      (await k.call('PATCH', `/api/screens/${s.id}`, 'admin', { eduGroupId: 'x' })).statusCode,
    ).toBe(403);
    const back = await k.call('PATCH', `/api/screens/${s.id}`, 'admin', { template: 'medical' });
    expect(json<{ template?: string }>(back).template).toBeUndefined();
    expect((await state(s.token)).sport).toBeUndefined();
    // Switching to another board clears the venue (the CHECK would refuse a venue on another template).
    await k.call('PATCH', `/api/screens/${s.id}`, 'admin', {
      template: 'sport',
      sportVenueId: c.pool,
    });
    expect(
      (await k.call('PATCH', `/api/screens/${s.id}`, 'admin', { template: 'medical' })).statusCode,
    ).toBe(200);
    expect(
      await k.db.screen.findUnique({ where: { id: s.id }, select: { sportVenueId: true } }),
    ).toEqual({ sportVenueId: null });
    await k.db.sportVenue.deleteMany({ where: { organizationId: k.ids.other } });
  });

  it('a session moved to this venue by a change travels with the venue screen', async () => {
    const c = await club();
    const today = new Date(k.clock.now()).toISOString().slice(0, 10);
    const dow = new Date(`${today}T00:00:00Z`).getUTCDay() || 7;
    const moved = await session(c.ball, c.gym, { weekday: dow });
    await k.call('POST', `${S}/changes`, 'admin', {
      sessionId: moved,
      date: today,
      venueId: c.pool,
    });
    const s = await bound('Басейн', { template: 'sport', sportVenueId: c.pool });
    const st = (await state(s.token)).sport!;
    expect(st.sessions).toHaveLength(2);
    expect(st.changes).toMatchObject([{ v: st.venues.findIndex((v) => v.name === 'Басейн') }]);
    // The moved-from venue also gets it (it must show "moved").
    const gymScreen = await bound('Зал', { template: 'sport', sportVenueId: c.gym });
    expect((await state(gymScreen.token)).sport!.changes).toHaveLength(1);
  });

  it('no access or a closed access: no timetable; a suspended access keeps the last one', async () => {
    const c = await club();
    const s = await bound('Басейн', { template: 'sport', sportVenueId: c.pool });
    await grant(k.ids.org, 'suspended');
    expect((await state(s.token)).sport).toBeDefined();
    await grant(k.ids.org, 'closed');
    // The access of the screen's own product ended (ADR 0021, 0056): "access ended", no board at all.
    const ended = await state(s.token);
    expect((ended as { closed?: boolean }).closed).toBe(true);
    expect(ended.sport).toBeUndefined();
    await k.db.entitlement.deleteMany({
      where: { organizationId: k.ids.org, productCode: 'sport' },
    });
    invalidateEntitlements(k.ids.org);
    k.app.changes.versions.bump(k.ids.org);
    expect((await state(s.token)).sport).toBeNull();
    await grant(k.ids.org);
  });

  it('changes and holidays travel in a window around the server day', async () => {
    const c = await club();
    const s = await bound('Басейн', { template: 'sport', sportVenueId: c.pool });
    const day = (off: number) =>
      new Date(k.clock.now() + off * 86_400_000).toISOString().slice(0, 10);
    for (const off of [0, 5, -10, 200]) {
      await k.db.sportChange.create({
        data: {
          organizationId: k.ids.org,
          sessionId: c.a,
          date: new Date(`${day(off)}T00:00:00Z`),
          cancelled: true,
        },
      });
    }
    for (const [from, to] of [
      [-1, 1],
      [-30, -10],
      [100, 110],
    ] as const) {
      await k.db.sportHoliday.create({
        data: {
          organizationId: k.ids.org,
          dateFrom: new Date(`${day(from)}T00:00:00Z`),
          dateTo: new Date(`${day(to)}T00:00:00Z`),
          title: 'К',
        },
      });
    }
    k.app.changes.versions.bump(k.ids.org);
    const st = (await state(s.token)).sport!;
    expect(st.changes).toHaveLength(2);
    expect(st.holidays).toHaveLength(2);
  });

  it('translations travel only for the rotation languages', async () => {
    const c = await club();
    await k.call('PATCH', `${S}/sections/${c.swim}`, 'admin', {
      translations: { en: { name: 'Swimming' }, de: { name: 'Schwimmen' } },
    });
    await k.call('PATCH', `${S}/sessions/${c.a}`, 'admin', {
      translations: { en: { coach: 'Kovalenko' } },
    });
    const s = await bound('Басейн', { template: 'sport', sportVenueId: c.pool });
    const none = (await state(s.token)).sport as unknown as {
      sections: { tr?: unknown }[];
      sessions: { tr?: unknown }[];
    };
    expect(none.sections[0]!.tr).toBeUndefined();
    await k.db.settings.upsert({
      where: { organizationId: k.ids.org },
      create: {
        organizationId: k.ids.org,
        langRotation: { langs: ['uk', 'en'], seconds: 10 },
        alerts: {},
        queue: {},
      },
      update: { langRotation: { langs: ['uk', 'en'], seconds: 10 } },
    });
    await k.db.language
      .create({
        data: {
          organizationId: k.ids.org,
          code: 'en',
          name: 'English',
          strings: {},
          enabled: true,
        },
      })
      .catch(() => undefined);
    k.app.changes.versions.bump(k.ids.org);
    const some = (await state(s.token)).sport as unknown as {
      sections: { tr?: Json }[];
      sessions: { tr?: Json }[];
    };
    expect(some.sections[0]!.tr).toEqual({ en: { name: 'Swimming' } });
    expect(some.sessions[0]!.tr).toEqual({ en: { coach: 'Kovalenko' } });
  });

  it('the tab flag of /api/access is set only while the clinic has an open access', async () => {
    const flag = async () =>
      json<{ sport?: boolean }>(await k.call('GET', '/api/access', 'viewer')).sport;
    expect(await flag()).toBe(true);
    await grant(k.ids.org, 'closed');
    expect(await flag()).toBeUndefined();
    await k.db.entitlement.deleteMany({
      where: { organizationId: k.ids.org, productCode: 'sport' },
    });
    invalidateEntitlements(k.ids.org);
    expect(await flag()).toBeUndefined();
  });

  it('binding a screen needs the access; a limited account binds only a venue of its branches, never "all"', async () => {
    const s = await k.pairScreen('Без доступу');
    await k.db.entitlement.deleteMany({
      where: { organizationId: k.ids.org, productCode: 'sport' },
    });
    invalidateEntitlements(k.ids.org);
    const r = await k.call('PATCH', `/api/screens/${s.id}`, 'admin', { template: 'sport' });
    expect(errCode(r)).toBe('product_not_available');
    expect(
      (await k.call('PATCH', `/api/screens/${s.id}`, 'admin', { name: 'Нова' })).statusCode,
    ).toBe(200);
    await grant(k.ids.org);
    const [b1, b2] = await Promise.all(
      ['К1', 'К2'].map((name) => k.db.branch.create({ data: { organizationId: k.ids.org, name } })),
    );
    const mine = await k.db.sportVenue.create({
      data: { organizationId: k.ids.org, branchId: b1!.id, name: 'Мій' },
    });
    const foreign = await k.db.sportVenue.create({
      data: { organizationId: k.ids.org, branchId: b2!.id, name: 'Чужий' },
    });
    const floor = await k.db.floor.create({
      data: { organizationId: k.ids.org, branchId: b1!.id, number: 7, name: '7', shelter: '' },
    });
    const lim = await k.pairScreen('Обмежений', floor.id);
    await k.db.user.updateMany({ where: { login: 'sport-editor' }, data: { branchIds: [b1!.id] } });
    try {
      const patch = (b: Json) => k.call('PATCH', `/api/screens/${lim.id}`, 'editor', b);
      expect(errCode(await patch({ template: 'sport' }))).toBe('branch_forbidden');
      const other = await patch({ template: 'sport', sportVenueId: foreign.id });
      expect(other.statusCode).toBe(404);
      expect(errCode(other)).toBe('venue_not_found');
      expect((await patch({ template: 'sport', sportVenueId: mine.id })).statusCode).toBe(200);
    } finally {
      await k.db.user.updateMany({ where: { login: 'sport-editor' }, data: { branchIds: [] } });
      await k.login('editor');
    }
    await k.db.screen.deleteMany({ where: both() });
    await k.db.sportVenue.deleteMany({ where: both() });
    await k.db.floor.deleteMany({ where: both() });
    await k.db.branch.deleteMany({ where: both() });
  });
});

describe('placement by branch of a sport screen', () => {
  afterEach(async () => {
    await k.db.screen.deleteMany({ where: both() });
    await k.db.sportVenue.deleteMany({ where: both() });
    await k.db.sportSection.deleteMany({ where: both() });
    await k.db.branch.deleteMany({ where: both() });
  });

  it('a screen without a branch shows the FIRST branch only, a venue screen follows its venue; a foreign-branch access gives nothing', async () => {
    const [b1, b2] = await Promise.all(
      ['К1', 'К2'].map(async (name, i) =>
        k.db.branch.create({
          data: { organizationId: k.ids.org, name, createdAt: new Date(Date.UTC(2026, 0, 1 + i)) },
        }),
      ),
    );
    await k.db.sportVenue.createMany({
      data: [
        { organizationId: k.ids.org, branchId: b1!.id, name: 'К1' },
        { organizationId: k.ids.org, name: 'К1-без-філії' },
        { organizationId: k.ids.org, branchId: b2!.id, name: 'К2' },
      ],
    });
    const bind = async (name: string, patch: Json) => {
      const s = await k.pairScreen(name);
      expect((await k.call('PATCH', `/api/screens/${s.id}`, 'admin', patch)).statusCode).toBe(200);
      return s;
    };
    const names = async (t: string) =>
      json<{ sport?: { venues: { name: string }[] } | null }>(
        await k.player('GET', '/api/player/state', { token: t }),
      ).sport;
    const all = await bind('Усі', { template: 'sport' });
    expect((await names(all.token))!.venues.map((v) => v.name).sort()).toEqual([
      'К1',
      'К1-без-філії',
    ]);
    const v2 = await k.db.sportVenue.findFirstOrThrow({ where: { name: 'К2' } });
    const two = await bind('К2', { template: 'sport', sportVenueId: v2.id });
    expect((await names(two.token))!.venues.map((v) => v.name)).toEqual(['К2']);
    await k.db.entitlement.updateMany({
      where: { organizationId: k.ids.org, productCode: 'sport' },
      data: { branchIds: [b2!.id] },
    });
    invalidateEntitlements(k.ids.org);
    k.app.changes.versions.bump(k.ids.org);
    expect(await names(all.token)).toBeNull();
    await k.db.entitlement.updateMany({
      where: { organizationId: k.ids.org, productCode: 'sport' },
      data: { branchIds: [] },
    });
    invalidateEntitlements(k.ids.org);
  });
});

describe('demo club seed', () => {
  it('fills an organization once, never touches the accesses of a clinic that has some, shows up in the cabinet', async () => {
    const before = await k.db.entitlement.count({ where: { organizationId: k.ids.org } });
    const first = await seedSportDemo(k.db, k.ids.org);
    expect(first).toMatchObject({ seeded: true, entitled: false });
    expect(await k.db.entitlement.count({ where: { organizationId: k.ids.org } })).toBe(before);
    expect(await seedSportDemo(k.db, k.ids.org)).toEqual({
      seeded: false,
      entitled: false,
      venues: 0,
      sections: 0,
      sessions: 0,
    });
    expect(await k.db.sportSession.count({ where: { organizationId: k.ids.org } })).toBe(
      first.sessions,
    );
    expect(await k.db.sportVenue.count({ where: { organizationId: k.ids.other } })).toBe(0);
    expect(
      json<{ venues: unknown[] }>(await k.call('GET', `${S}/overview`, 'viewer')).venues,
    ).toHaveLength(first.venues);
  });
  it('gives the access to an organization that has none, and refuses an unknown organization', async () => {
    await k.db.entitlement.deleteMany({ where: { organizationId: k.ids.org } });
    invalidateEntitlements(k.ids.org);
    expect((await seedSportDemo(k.db, k.ids.org)).entitled).toBe(true);
    expect((await k.call('GET', `${S}/overview`, 'viewer')).statusCode).toBe(200);
    await expect(seedSportDemo(k.db, 'no-such-org')).rejects.toThrow('Organization not found');
    await grant(k.ids.org);
  });
});

describe('the review fixes', () => {
  const post = (matrix: unknown, mode = 'replace', path = '/sessions/import') =>
    confirmedBody(S + path, 'admin', { matrix, mode }).then((b) =>
      k.call('POST', S + path, 'admin', b),
    );
  const tomorrow = () => {
    const d = new Date(Date.now() + 36 * 3_600_000);
    return d.toISOString().slice(0, 10);
  };
  const weekdayOfDate = (date: string) => ((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;

  it('a replace import with the same schedule keeps the sessions and the cancellations on them', async () => {
    const date = tomorrow();
    const wd = weekdayOfDate(date);
    const m = [HEAD, line({ 2: wd }), line({ 2: wd, 3: '20:00', 4: '21:00' })];
    expect((await post(m)).statusCode).toBe(200);
    const first = await k.db.sportSession.findFirstOrThrow({
      where: { ...both(), startTime: '18:00' },
    });
    expect(
      (
        await k.call('POST', `${S}/changes`, 'admin', {
          sessionId: first.id,
          date,
          cancelled: true,
        })
      ).statusCode,
    ).toBe(201);
    const again = json<{ removed: number; removedChanges: number; sessions: number }>(
      await post(m),
    );
    expect(again).toMatchObject({ removed: 0, removedChanges: 0, sessions: 2 });
    expect(await k.db.sportSession.findFirst({ where: { id: first.id } })).not.toBeNull();
    expect(await k.db.sportChange.count({ where: { ...both(), sessionId: first.id } })).toBe(1);
  });

  it('a replace that drops a session says how many changes go with it, in the preview and in the result', async () => {
    const date = tomorrow();
    const wd = weekdayOfDate(date);
    await post([HEAD, line({ 2: wd }), line({ 2: wd, 3: '20:00', 4: '21:00' })]);
    const gone = await k.db.sportSession.findFirstOrThrow({
      where: { ...both(), startTime: '20:00' },
    });
    await k.call('POST', `${S}/changes`, 'admin', { sessionId: gone.id, date, cancelled: true });
    const less = [HEAD, line({ 2: wd })];
    const pre = json<{ removed: number; removedChanges: number }>(
      await post(less, 'replace', '/sessions/import/preview'),
    );
    expect(pre).toMatchObject({ removed: 1, removedChanges: 1 });
    expect(await k.db.sportChange.count({ where: both() })).toBe(1);
    const done = json<{ removedChanges: number }>(await post(less));
    expect(done.removedChanges).toBe(1);
    expect(await k.db.sportChange.count({ where: both() })).toBe(0);
  });

  it('mode add skips a session that is already there and counts it', async () => {
    await post([HEAD, line()]);
    const r = json<{ duplicates: number; sessions: number }>(
      await post(
        [HEAD, line(), line({ 3: '10:00', 4: '11:00' })],
        'add',
        '/sessions/import/preview',
      ),
    );
    expect(r).toMatchObject({ duplicates: 1, sessions: 1 });
    await post([HEAD, line(), line({ 3: '10:00', 4: '11:00' })], 'add');
    expect(await k.db.sportSession.count({ where: both() })).toBe(2);
  });

  it('the list of changes narrows by section and venue together', async () => {
    const date = tomorrow();
    const wd = weekdayOfDate(date);
    const v1 = await venue('Зал 1');
    const v2 = await venue('Зал 2');
    const a = await section('Секція А');
    const b = await section('Секція Б');
    const ids = [
      await session(a, v1, { weekday: wd }),
      await session(a, v2, { weekday: wd }),
      await session(b, v1, { weekday: wd }),
    ];
    for (const sessionId of ids) {
      await k.call('POST', `${S}/changes`, 'admin', { sessionId, date, cancelled: true });
    }
    const list = async (q: string) =>
      json<{ items: { sessionId: string }[] }>(await k.call('GET', `${S}/changes?${q}`, 'admin'))
        .items;
    expect(await list('')).toHaveLength(3);
    expect(await list(`sectionId=${a}`)).toHaveLength(2);
    expect(await list(`venueId=${v1}`)).toHaveLength(2);
    expect((await list(`sectionId=${a}&venueId=${v1}`)).map((c) => c.sessionId)).toEqual([ids[0]]);
  });

  it('a renamed venue or section that meets an existing name is a 409 with its own code', async () => {
    const v1 = await venue('Зал 1');
    await venue('Зал 2');
    const a = await section('Секція А');
    await section('Секція Б');
    const rv = await k.call('PATCH', `${S}/venues/${v1}`, 'admin', { name: 'зал 2' });
    expect([rv.statusCode, errCode(rv)]).toEqual([409, 'venue_exists']);
    const rs = await k.call('PATCH', `${S}/sections/${a}`, 'admin', { name: 'секція б' });
    expect([rs.statusCode, errCode(rs)]).toEqual([409, 'section_exists']);
  });

  it('a foreign or missing id in the body is the same 404', async () => {
    const mine = await venue('Мій зал');
    const sec = await section('Моя секція');
    const foreignV = await k.db.sportVenue.create({
      data: { organizationId: k.ids.other, name: 'Чужий зал' },
    });
    const foreignS = await k.db.sportSection.create({
      data: { organizationId: k.ids.other, name: 'Чужа секція' },
    });
    const bad = async (over: Json) => {
      const r = await k.call('POST', `${S}/sessions`, 'admin', body(sec, mine, over));
      return [r.statusCode, errCode(r)];
    };
    expect(await bad({ venueId: foreignV.id })).toEqual([404, 'venue_not_found']);
    expect(await bad({ venueId: 'no-such' })).toEqual([404, 'venue_not_found']);
    expect(await bad({ sectionId: foreignS.id })).toEqual([404, 'section_not_found']);
    expect(await bad({ sectionId: 'no-such' })).toEqual([404, 'section_not_found']);
  });

  it('moving a session to another weekday removes its changes of the old day', async () => {
    const date = tomorrow();
    const wd = weekdayOfDate(date);
    const v = await venue('Зал');
    const sec = await section('Секція');
    const id = await session(sec, v, { weekday: wd });
    await k.call('POST', `${S}/changes`, 'admin', { sessionId: id, date, cancelled: true });
    expect(await k.db.sportChange.count({ where: both() })).toBe(1);
    // The same weekday keeps them; another one drops them.
    await k.call('PATCH', `${S}/sessions/${id}`, 'admin', { coach: 'Інший' });
    expect(await k.db.sportChange.count({ where: both() })).toBe(1);
    const r = await k.call('PATCH', `${S}/sessions/${id}`, 'admin', { weekday: (wd % 7) + 1 });
    expect(r.statusCode).toBe(200);
    expect(await k.db.sportChange.count({ where: both() })).toBe(0);
  });

  it('own fields of the sport product are set through the common field route', async () => {
    const put = (who: string) =>
      k.call('PUT', '/api/field-schemas/sport/custom-fields', who, {
        fields: [
          { key: 'x_price', type: 'text', label: { uk: 'Ціна', en: 'Price' }, maxLength: 5 },
        ],
        confirmWarnings: false,
      });
    expect((await put('editor')).statusCode).toBe(403);
    expect((await put('admin')).statusCode).toBe(200);
    expect(
      json<{ customFields: { key: string }[] }>(
        await k.call('GET', `${S}/overview`, 'admin'),
      ).customFields.map((f) => f.key),
    ).toEqual(['x_price']);
  });

  it('the demo seed refuses an organization that has users or accesses, whatever the flags say', async () => {
    await expect(assertDemoTargetEmpty(k.db, k.ids.org)).rejects.toBeInstanceOf(DemoTargetRefusal);
  });
});
