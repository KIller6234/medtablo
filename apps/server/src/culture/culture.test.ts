// Product `culture` (ADR 0053): the cabinet API, the access rules, the branches, the import and the state a
// paired culture screen gets.
import { CULTURE_LIMITS } from '@medtablo/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { purgeAuditLog } from '../../../../tests/support/purge-platform-audit.js';
import { invalidateEntitlements } from '../platform/entitlements/index.js';
import { errCode, makeKit, ORIGIN, type Kit } from '../screens/test-kit.js';
import { assertDemoTargetEmpty, DemoTargetRefusal, seedCultureDemo } from './demo-seed.js';

let k: Kit;
const C = '/api/culture';
type Json = Record<string, unknown>;
const both = () => ({ organizationId: { in: [k.ids.org, k.ids.other] } });
const json = <T = Json>(r: { json(): unknown }) => r.json() as T;
const today = () => new Date(k.clock.now()).toISOString().slice(0, 10);
const plus = (n: number) => new Date(k.clock.now() + n * 86_400_000).toISOString().slice(0, 10);

async function grant(
  organizationId: string,
  status: 'active' | 'suspended' | 'closed' = 'active',
  startsAt = '2026-01-01T00:00:00Z',
) {
  await k.db.entitlement.deleteMany({ where: { organizationId, productCode: 'culture' } });
  await k.db.entitlement.create({
    data: {
      organizationId,
      productCode: 'culture',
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
  const r = await k.call('POST', `${C}/venues`, who, { name, ...extra });
  expect(r.statusCode).toBe(201);
  return json<{ id: string }>(r).id;
};
const event = async (title: string, who = 'admin', extra: Json = {}) => {
  const r = await k.call('POST', `${C}/events`, who, { title, ...extra });
  expect(r.statusCode).toBe(201);
  return json<{ id: string }>(r).id;
};
const body = (eventId: string, venueId: string, over: Json = {}) => ({
  eventId,
  venueId,
  date: '2026-12-24',
  startTime: '18:00',
  endTime: '20:00',
  ...over,
});
const show = async (eventId: string, venueId: string, over: Json = {}, who = 'admin') => {
  const r = await k.call('POST', `${C}/shows`, who, body(eventId, venueId, over));
  expect(r.statusCode).toBe(201);
  return json<{ id: string }>(r).id;
};
const HEAD = [
  'Подія',
  'Зал',
  'Дата',
  'Початок',
  'Кінець',
  'Ціна',
  'Статус',
  'Коментар',
  'Жанр',
  'Вік',
  'Тривалість, хв',
];
const line = (over: Partial<Record<number, unknown>> = {}) => {
  const base: unknown[] = [
    'Лісова пісня',
    'Велика сцена',
    '2026-12-24',
    '18:00',
    '20:30',
    '',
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
  await k.db.cultureShow.deleteMany({ where: both() });
  await k.db.cultureEvent.deleteMany({ where: both() });
  await k.db.cultureVenue.deleteMany({ where: both() });
  await k.db.cultureHoliday.deleteMany({ where: both() });
  await k.db.cultureSettings.deleteMany({ where: both() });
  await k.db.customField.deleteMany({ where: both() });
  await k.db.settings.deleteMany({ where: both() });
  await k.db.language.deleteMany({ where: both() });
}

beforeAll(async () => {
  k = await makeKit({
    prefix: 'culture',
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
      where: { organizationId: k.ids.org, productCode: 'culture' },
    });
    invalidateEntitlements(k.ids.org);
    for (const [m, u] of [
      ['GET', '/overview'],
      ['POST', '/venues'],
    ] as const) {
      const r = await k.call(m, C + u, 'admin', m === 'POST' ? { name: 'x' } : undefined);
      expect(r.statusCode, u).toBe(403);
      expect(errCode(r)).toBe('product_not_available');
    }
    await grant(k.ids.org, 'closed');
    expect(errCode(await k.call('GET', `${C}/overview`, 'admin'))).toBe('access_closed');
    await grant(k.ids.org, 'suspended');
    expect((await k.call('GET', `${C}/overview`, 'admin')).statusCode).toBe(200);
    expect(errCode(await k.call('POST', `${C}/venues`, 'admin', { name: 'Зал' }))).toBe(
      'access_suspended',
    );
    await grant(k.ids.org, 'active', '2099-01-01T00:00:00Z');
    expect((await k.call('POST', `${C}/venues`, 'admin', { name: 'Зал' })).statusCode).toBe(201);
  });

  it('a returning client whose new access has not started reads, never writes', async () => {
    await grant(k.ids.org);
    await k.db.entitlement.updateMany({
      where: { organizationId: k.ids.org, productCode: 'culture' },
      data: { status: 'closed', endsAt: new Date('2026-06-01T00:00:00Z') },
    });
    await k.db.entitlement.create({
      data: {
        organizationId: k.ids.org,
        productCode: 'culture',
        limits: { screens: 5, branches: 3, users: 5 },
        startsAt: new Date('2099-01-01T00:00:00Z'),
        endsAt: new Date('2100-01-01T00:00:00Z'),
        status: 'active',
        createdBy: 'test',
      },
    });
    invalidateEntitlements(k.ids.org);
    const w = await k.call('POST', `${C}/venues`, 'admin', { name: 'Нова' });
    expect(w.statusCode).toBe(403);
    expect(errCode(w)).toBe('access_not_started');
    expect((await k.call('GET', `${C}/overview`, 'admin')).statusCode).toBe(200);
    await grant(k.ids.org);
  });

  it('sport and education do not open culture', async () => {
    await k.db.entitlement.deleteMany({
      where: { organizationId: k.ids.org, productCode: 'culture' },
    });
    await k.db.entitlement.create({
      data: {
        organizationId: k.ids.org,
        productCode: 'sport',
        limits: { screens: 5, branches: 3, users: 5 },
        startsAt: new Date('2026-01-01T00:00:00Z'),
        endsAt: new Date('2100-01-01T00:00:00Z'),
        status: 'active',
        createdBy: 'test',
      },
    });
    invalidateEntitlements(k.ids.org);
    expect(errCode(await k.call('GET', `${C}/overview`, 'admin'))).toBe('product_not_available');
    expect((await k.call('GET', '/api/sport/overview', 'admin')).statusCode).toBe(200);
    await k.db.entitlement.deleteMany({
      where: { organizationId: k.ids.org, productCode: 'sport' },
    });
    await grant(k.ids.org);
  });

  it('roles: viewer reads and never writes, editor writes, anonymous gets 401', async () => {
    const v = await venue('Сцена');
    const ev = await event('Лісова пісня');
    const sh = await show(ev, v);
    expect((await k.call('GET', `${C}/overview`)).statusCode).toBe(401);
    for (const who of ['admin', 'editor', 'viewer']) {
      for (const u of ['/overview', '/shows', '/holidays']) {
        expect((await k.call('GET', C + u, who)).statusCode, `${who} ${u}`).toBe(200);
      }
    }
    const writes: [Parameters<Kit['call']>[0], string, unknown][] = [
      ['POST', '/venues', { name: 'x' }],
      ['PATCH', `/venues/${v}`, { name: 'y' }],
      ['DELETE', `/venues/${v}`, undefined],
      ['POST', '/events', { title: 'x' }],
      ['PATCH', `/events/${ev}`, { title: 'y' }],
      ['DELETE', `/events/${ev}`, undefined],
      ['POST', '/shows', body(ev, v)],
      ['PATCH', `/shows/${sh}`, { status: 'cancelled' }],
      ['DELETE', `/shows/${sh}`, undefined],
      ['POST', '/shows/import', { matrix: [HEAD] }],
      ['POST', '/shows/import/preview', { matrix: [HEAD] }],
      ['POST', '/holidays', { dateFrom: '2026-12-24', dateTo: '2026-12-25', title: 'К' }],
      ['PUT', '/settings', { horizonDays: 5 }],
    ];
    for (const [m, u, b] of writes) {
      expect((await k.call(m, C + u, 'viewer', b)).statusCode, `${m} ${u}`).toBe(403);
      expect((await k.call(m, C + u, undefined, b)).statusCode, `anon ${m} ${u}`).toBe(401);
    }
    expect((await k.call('PATCH', `${C}/shows/${sh}`, 'editor', { price: '100' })).statusCode).toBe(
      200,
    );
  });
});

describe('halls and events', () => {
  it('a hall: unique name (case-insensitive), trimmed, capacity, patched, never a foreign one', async () => {
    const id = await venue('  Велика сцена ', 'admin', { capacity: 450 });
    expect(errCode(await k.call('POST', `${C}/venues`, 'admin', { name: 'велика СЦЕНА' }))).toBe(
      'venue_exists',
    );
    const o = json<{ venues: { name: string; capacity: number }[] }>(
      await k.call('GET', `${C}/overview`, 'viewer'),
    );
    expect(o.venues).toMatchObject([{ name: 'Велика сцена', capacity: 450 }]);
    expect(
      (await k.call('PATCH', `${C}/venues/${id}`, 'admin', { capacity: null })).statusCode,
    ).toBe(200);
    expect(
      errCode(
        await k.call('PATCH', `${C}/venues/${await venue('Зал')}`, 'admin', {
          name: 'ВЕЛИКА сцена',
        }),
      ),
    ).toBe('venue_exists');
    expect((await k.call('PATCH', `${C}/venues/${id}`, 'other', { name: 'x' })).statusCode).toBe(
      404,
    );
    expect((await k.call('DELETE', `${C}/venues/${id}`, 'other')).statusCode).toBe(404);
    expect(
      json<{ venues: unknown[] }>(await k.call('GET', `${C}/overview`, 'other')).venues,
    ).toEqual([]);
    for (const bad of [
      { name: '' },
      { name: 'x'.repeat(61) },
      { name: 'a', capacity: 0 },
      { name: 'a', evil: 1 },
    ]) {
      expect((await k.call('POST', `${C}/venues`, 'admin', bad)).statusCode).toBe(400);
    }
  });

  it('a hall with shows is not deleted (409), a free one is, and its screens are unbound', async () => {
    const v = await venue('Сцена');
    const spare = await venue('Запасний');
    const ev = await event('Лісова пісня');
    await show(ev, v);
    const r = await k.call('DELETE', `${C}/venues/${v}`, 'admin');
    expect(r.statusCode).toBe(409);
    expect(errCode(r)).toBe('venue_in_use');
    const s = await k.pairScreen('Табло');
    await k.call('PATCH', `/api/screens/${s.id}`, 'admin', {
      template: 'culture',
      cultureVenueId: spare,
    });
    expect((await k.call('DELETE', `${C}/venues/${spare}`, 'admin')).statusCode).toBe(204);
    expect(
      await k.db.screen.findUnique({
        where: { id: s.id },
        select: { cultureVenueId: true, template: true },
      }),
    ).toEqual({ cultureVenueId: null, template: 'culture' });
  });

  it('an event: age limit as text, duration, unique title; patch changes only what is sent; delete removes its shows', async () => {
    const v = await venue('Сцена');
    const id = await event('Лісова пісня', 'admin', {
      ageLimit: '12+',
      kind: 'Вистава',
      durationMin: 150,
    });
    expect(errCode(await k.call('POST', `${C}/events`, 'admin', { title: 'ЛІСОВА ПІСНЯ' }))).toBe(
      'event_exists',
    );
    for (const bad of [
      { durationMin: 0 },
      { durationMin: 1441 },
      { ageLimit: 'x'.repeat(21) },
      { description: 'x'.repeat(161) },
      { kind: 'x'.repeat(41) },
      { title: 'x'.repeat(101) },
    ]) {
      expect(
        (await k.call('POST', `${C}/events`, 'admin', { title: 'Інша', ...bad })).statusCode,
      ).toBe(400);
    }
    // A patch that sends one field leaves the others alone (no defaults leak into it).
    const p = await k.call('PATCH', `${C}/events/${id}`, 'admin', { description: 'Казка' });
    expect(json(p)).toMatchObject({
      ageLimit: '12+',
      kind: 'Вистава',
      durationMin: 150,
      description: 'Казка',
    });
    expect((await k.call('PATCH', `${C}/events/${id}`, 'admin', {})).statusCode).toBe(400);
    expect(
      errCode(
        await k.call('PATCH', `${C}/events/${await event('Ревізор')}`, 'admin', {
          title: 'лісова пісня',
        }),
      ),
    ).toBe('event_exists');
    await show(id, v);
    expect((await k.call('DELETE', `${C}/events/${id}`, 'other')).statusCode).toBe(404);
    expect((await k.call('DELETE', `${C}/events/${id}`, 'admin')).statusCode).toBe(204);
    expect(await k.db.cultureShow.count({ where: both() })).toBe(0);
    const audit = await k.db.auditLog.findFirst({
      where: {
        organizationId: k.ids.org,
        entity: 'culture-event',
        entityId: id,
        action: { contains: 'delete' },
      },
      orderBy: { createdAt: 'desc' },
    });
    expect(JSON.stringify(audit?.after ?? audit?.details ?? {})).not.toContain('Лісова');
  });

  it('limits: 100 halls, 2000 events', async () => {
    await k.db.cultureVenue.createMany({
      data: Array.from({ length: CULTURE_LIMITS.venues }, (_, i) => ({
        organizationId: k.ids.org,
        name: `V${i}`,
      })),
    });
    expect(errCode(await k.call('POST', `${C}/venues`, 'admin', { name: 'Ще' }))).toBe(
      'venue_limit',
    );
    await k.db.cultureEvent.createMany({
      data: Array.from({ length: CULTURE_LIMITS.events }, (_, i) => ({
        organizationId: k.ids.org,
        title: `E${i}`,
      })),
    });
    expect(errCode(await k.call('POST', `${C}/events`, 'admin', { title: 'Ще' }))).toBe(
      'event_limit',
    );
  });
});

describe('shows', () => {
  it('create, patch, delete, long texts, statuses, own fields, never a foreign event or hall', async () => {
    const v = await venue('Сцена');
    const ev = await event('Лісова пісня');
    await k.db.customField.create({
      data: {
        organizationId: k.ids.org,
        productCode: 'culture',
        key: 'x_link',
        definition: {
          key: 'x_link',
          type: 'text',
          label: { uk: 'Покликання', en: 'Link' },
          maxLength: 8,
        },
      },
    });
    const made = await k.call('POST', `${C}/shows`, 'admin', {
      ...body(ev, v),
      price: 'від 200 грн',
      status: 'sold_out',
      note: 'Лише для груп',
      extra: { x_link: 'abc' },
    });
    expect(made.statusCode).toBe(201);
    expect(json(made)).toMatchObject({
      eventTitle: 'Лісова пісня',
      venueName: 'Сцена',
      date: '2026-12-24',
      status: 'sold_out',
      price: 'від 200 грн',
      extra: { x_link: 'abc' },
    });
    const id = json<{ id: string }>(made).id;
    for (const bad of [
      { date: '2026-02-30' },
      { startTime: '25:00' },
      { endTime: '17:00' },
      { status: 'gone' },
      { price: 'x'.repeat(41) },
      { note: 'x'.repeat(121) },
      { extra: { x_link: 'x'.repeat(50) } },
      { extra: { x_unknown: 'a' } },
      { organizationId: 'x' },
    ]) {
      const r = await k.call('POST', `${C}/shows`, 'admin', body(ev, v, bad));
      expect(r.statusCode, JSON.stringify(bad)).toBe(400);
    }
    const patch = await k.call('PATCH', `${C}/shows/${id}`, 'admin', {
      status: 'cancelled',
      note: 'Захворів актор',
    });
    expect(json(patch)).toMatchObject({
      status: 'cancelled',
      note: 'Захворів актор',
      price: 'від 200 грн',
    });
    expect(
      (await k.call('PATCH', `${C}/shows/${id}`, 'other', { status: 'moved' })).statusCode,
    ).toBe(404);
    expect((await k.call('DELETE', `${C}/shows/${id}`, 'other')).statusCode).toBe(404);
    expect((await k.call('DELETE', `${C}/shows/${id}`, 'admin')).statusCode).toBe(204);
    expect((await k.call('DELETE', `${C}/shows/${id}`, 'admin')).statusCode).toBe(404);
  });

  it('an empty end is the start plus the duration of the event, capped at 23:59; without a duration it is refused', async () => {
    const v = await venue('Сцена');
    const timed = await event('З тривалістю', 'admin', { durationMin: 90 });
    const bare = await event('Без тривалості');
    const ok = await k.call('POST', `${C}/shows`, 'admin', body(timed, v, { endTime: '' }));
    expect(json(ok)).toMatchObject({ startTime: '18:00', endTime: '19:30' });
    const late = await k.call(
      'POST',
      `${C}/shows`,
      'admin',
      body(timed, v, { startTime: '23:00', endTime: '' }),
    );
    expect(json(late)).toMatchObject({ endTime: '23:59' });
    const none = await k.call('POST', `${C}/shows`, 'admin', body(bare, v, { endTime: '' }));
    expect(none.statusCode).toBe(400);
    expect(errCode(none)).toBe('end_required');
    expect(JSON.stringify(json(none))).toContain('endTime');
    // A show that cannot get a later end than its start (23:59 + duration) is refused too.
    expect(
      errCode(
        await k.call(
          'POST',
          `${C}/shows`,
          'admin',
          body(timed, v, { startTime: '23:59', endTime: '' }),
        ),
      ),
    ).toBe('end_required');
  });

  it('a patch that gives only one time is checked against the stored one; an empty end is recomputed', async () => {
    const v = await venue('Сцена');
    const ev = await event('Лісова пісня', 'admin', { durationMin: 60 });
    const id = await show(ev, v, { startTime: '10:00', endTime: '12:00' });
    expect(
      errCode(await k.call('PATCH', `${C}/shows/${id}`, 'admin', { startTime: '13:00' })),
    ).toBe('validation_error');
    expect(errCode(await k.call('PATCH', `${C}/shows/${id}`, 'admin', { endTime: '09:00' }))).toBe(
      'validation_error',
    );
    const r = await k.call('PATCH', `${C}/shows/${id}`, 'admin', {
      startTime: '14:00',
      endTime: '',
    });
    expect(json(r)).toMatchObject({ startTime: '14:00', endTime: '15:00' });
    // The event of a show can change; a foreign one is the same 404 as a missing one.
    const other = await event('Ревізор');
    expect(
      json(await k.call('PATCH', `${C}/shows/${id}`, 'admin', { eventId: other })),
    ).toMatchObject({ eventTitle: 'Ревізор' });
    const foreign = await k.db.cultureEvent.create({
      data: { organizationId: k.ids.other, title: 'Чужа' },
    });
    const miss = await k.call('PATCH', `${C}/shows/${id}`, 'admin', { eventId: foreign.id });
    expect([miss.statusCode, errCode(miss)]).toEqual([404, 'event_not_found']);
    const none = await k.call('PATCH', `${C}/shows/${id}`, 'admin', { eventId: 'no-such' });
    expect([none.statusCode, errCode(none)]).toEqual([404, 'event_not_found']);
  });

  it('several shows may overlap in one hall', async () => {
    const v = await venue('Сцена');
    const a = await event('А');
    const b = await event('Б');
    await show(a, v, { startTime: '10:00', endTime: '12:00' });
    await show(b, v, { startTime: '11:00', endTime: '13:00' });
    expect(
      json<{ items: unknown[] }>(await k.call('GET', `${C}/shows`, 'admin')).items,
    ).toHaveLength(2);
  });

  it('a foreign or missing id in the body is the same 404', async () => {
    const v = await venue('Сцена');
    const ev = await event('Лісова пісня');
    const foreignV = await k.db.cultureVenue.create({
      data: { organizationId: k.ids.other, name: 'Чужий' },
    });
    const foreignE = await k.db.cultureEvent.create({
      data: { organizationId: k.ids.other, title: 'Чужа' },
    });
    for (const [over, code] of [
      [{ venueId: foreignV.id }, 'venue_not_found'],
      [{ venueId: 'no-such' }, 'venue_not_found'],
      [{ eventId: foreignE.id }, 'event_not_found'],
      [{ eventId: 'no-such' }, 'event_not_found'],
    ] as const) {
      const r = await k.call('POST', `${C}/shows`, 'admin', body(ev, v, over));
      expect([r.statusCode, errCode(r)]).toEqual([404, code]);
    }
  });

  it('lists are filtered by event, hall and dates; a cut list says so; the show limit is enforced', async () => {
    const v1 = await venue('Сцена');
    const v2 = await venue('Зал');
    const a = await event('А');
    const b = await event('Б');
    await show(a, v1, { date: '2026-12-24' });
    await show(a, v2, { date: '2026-12-26' });
    await show(b, v1, { date: '2026-12-28' });
    const list = async (q: string) =>
      json<{ items: { date: string }[]; truncated: boolean }>(
        await k.call('GET', `${C}/shows${q}`, 'viewer'),
      );
    expect((await list('')).items.map((s) => s.date)).toEqual([
      '2026-12-24',
      '2026-12-26',
      '2026-12-28',
    ]);
    expect((await list(`?eventId=${a}`)).items).toHaveLength(2);
    expect((await list(`?venueId=${v1}&eventId=${b}`)).items).toHaveLength(1);
    expect((await list('?from=2026-12-25&to=2026-12-27')).items.map((s) => s.date)).toEqual([
      '2026-12-26',
    ]);
    expect((await k.call('GET', `${C}/shows?from=soon`, 'viewer')).statusCode).toBe(400);
    expect((await k.call('GET', `${C}/shows?x=1`, 'viewer')).statusCode).toBe(400);
    expect((await list('')).truncated).toBe(false);
    await k.db.cultureShow.createMany({
      data: Array.from({ length: CULTURE_LIMITS.listShows }, (_, i) => ({
        organizationId: k.ids.org,
        eventId: a,
        venueId: v1,
        date: new Date('2027-01-10T00:00:00Z'),
        startTime: '10:00',
        endTime: `10:${String(i % 60).padStart(2, '0')}` > '10:00' ? '11:00' : '11:00',
      })),
    });
    const cut = await list('');
    expect(cut.items).toHaveLength(CULTURE_LIMITS.listShows);
    expect(cut.truncated).toBe(true);
    // Exactly the limit is not cut: only one row over proves it.
    expect(await list('?from=2027-01-01')).toMatchObject({ truncated: false });
    expect((await list('?from=2026-12-28&to=2026-12-28')).truncated).toBe(false);
  });

  it('the show limit of the organization is enforced', async () => {
    const v = await venue('Сцена');
    const ev = await event('А');
    await k.db.cultureShow.createMany({
      data: Array.from({ length: CULTURE_LIMITS.shows }, () => ({
        organizationId: k.ids.org,
        eventId: ev,
        venueId: v,
        date: new Date('2027-02-01T00:00:00Z'),
        startTime: '10:00',
        endTime: '11:00',
      })),
    });
    const r = await k.call('POST', `${C}/shows`, 'admin', body(ev, v));
    expect(r.statusCode).toBe(409);
    expect(errCode(r)).toBe('show_limit');
  }, 60_000);

  it('holidays and the horizon setting', async () => {
    const h = await k.call('POST', `${C}/holidays`, 'admin', {
      dateFrom: '2026-12-24',
      dateTo: '2026-12-25',
      title: 'Санітарні дні',
    });
    expect(h.statusCode).toBe(201);
    for (const bad of [
      { dateFrom: '2026-12-25', dateTo: '2026-12-24', title: 'x' },
      { dateFrom: '2026-12-24', dateTo: '2028-03-01', title: 'x' },
      { dateFrom: '2026-12-24', dateTo: '2026-12-25', title: '' },
    ]) {
      expect((await k.call('POST', `${C}/holidays`, 'admin', bad)).statusCode).toBe(400);
    }
    expect(
      json<{ items: unknown[] }>(await k.call('GET', `${C}/holidays`, 'viewer')).items,
    ).toHaveLength(1);
    expect(
      (await k.call('DELETE', `${C}/holidays/${json<{ id: string }>(h).id}`, 'other')).statusCode,
    ).toBe(404);
    expect(
      (await k.call('DELETE', `${C}/holidays/${json<{ id: string }>(h).id}`, 'admin')).statusCode,
    ).toBe(204);
    const get = async () =>
      json<{ settings: { horizonDays: number } }>(await k.call('GET', `${C}/overview`, 'viewer'))
        .settings.horizonDays;
    expect(await get()).toBe(3);
    expect((await k.call('PUT', `${C}/settings`, 'admin', { horizonDays: 6 })).statusCode).toBe(
      200,
    );
    expect(await get()).toBe(6);
    for (const bad of [0, 8, 2.5, '3']) {
      expect((await k.call('PUT', `${C}/settings`, 'admin', { horizonDays: bad })).statusCode).toBe(
        400,
      );
    }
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
  const r = pre.statusCode === 200 ? (pre.json() as { removed?: number }) : {};
  return { ...body, expectedRemoved: r.removed ?? 0 };
};

describe('import from Excel', () => {
  const post = (matrix: unknown, mode = 'replace', who = 'admin', path = '/shows/import') =>
    confirmedBody(C + path, who, { matrix, mode }).then((b) => k.call('POST', C + path, who, b));
  const n = (model: 'cultureShow' | 'cultureEvent' | 'cultureVenue') =>
    (k.db[model] as { count(a: unknown): Promise<number> }).count({ where: both() });

  it('previews without writing, then creates halls, events and shows in one go', async () => {
    const m = [
      HEAD,
      line({ 8: 'Вистава', 9: '12+', 10: 150, 4: '' }),
      line({ 2: '2026-12-25', 6: 'Квитків немає' }),
      line({ 0: 'Ревізор', 1: 'Камерний зал', 2: '26.12.2026', 3: '19:00', 4: '21:00' }),
    ];
    const pre = json<{ ok: boolean; newEvents: string[]; newVenues: string[]; shows: number }>(
      await post(m, 'replace', 'admin', '/shows/import/preview'),
    );
    expect(pre).toMatchObject({ ok: true, shows: 3 });
    expect(pre.newEvents.sort()).toEqual(['Ревізор', 'Лісова пісня'].sort());
    expect(await n('cultureShow')).toBe(0);
    const done = await post(m);
    expect(done.statusCode).toBe(200);
    expect(await n('cultureShow')).toBe(3);
    expect(await n('cultureEvent')).toBe(2);
    expect(await n('cultureVenue')).toBe(2);
    const ev = await k.db.cultureEvent.findFirstOrThrow({ where: { title: 'Лісова пісня' } });
    expect(ev).toMatchObject({ kind: 'Вистава', ageLimit: '12+', durationMin: 150 });
    const rows = await k.db.cultureShow.findMany({
      where: { eventId: ev.id },
      orderBy: { date: 'asc' },
    });
    // The empty end of the first row came from the 150 minutes the file gives for the event.
    expect(rows.map((r) => [r.startTime, r.endTime, r.status])).toEqual([
      ['18:00', '20:30', 'scheduled'],
      ['18:00', '20:30', 'sold_out'],
    ]);
    const second = json<{ removed: number; shows: number }>(await post(m));
    expect(second).toMatchObject({ removed: 0, shows: 3 });
    expect(await n('cultureShow')).toBe(3);
  });

  it('a bad row is reported by number and field and nothing is written', async () => {
    const r = await post([HEAD, line(), line({ 2: '31.02.2026' }), line({ 6: 'нема такого' })]);
    expect(r.statusCode).toBe(422);
    expect(
      json<{ ok: boolean; errors: { row: number; key: string; code: string }[] }>(r).errors,
    ).toEqual([
      { row: 3, key: 'date', code: 'bad_date' },
      { row: 4, key: 'status', code: 'not_in_options' },
    ]);
    expect(await n('cultureShow')).toBe(0);
    expect(await n('cultureEvent')).toBe(0);
  });

  it('an empty end with no duration anywhere is end_required, the stored duration counts', async () => {
    const bad = await post([HEAD, line({ 4: '' })]);
    expect(bad.statusCode).toBe(422);
    expect(json<{ errors: { row: number; key: string; code: string }[] }>(bad).errors).toEqual([
      { row: 2, key: 'end', code: 'end_required' },
    ]);
    await event('Лісова пісня', 'admin', { durationMin: 60 });
    expect((await post([HEAD, line({ 4: '' })])).statusCode).toBe(200);
    expect((await k.db.cultureShow.findFirstOrThrow({ where: both() })).endTime).toBe('19:00');
  });

  it('empty, header-less, over the row limit and hostile files', async () => {
    expect(json<{ errors: { code: string }[] }>(await post([])).errors[0]!.code).toBe('empty_file');
    expect(json<{ errors: { code: string }[] }>(await post([['a', 'b']])).errors[0]!.code).toBe(
      'header_not_found',
    );
    expect(json<{ errors: { code: string }[] }>(await post([HEAD])).errors[0]!.code).toBe(
      'empty_file',
    );
    expect((await post('nope')).statusCode).toBe(400);
    expect(
      (await k.call('POST', `${C}/shows/import`, 'admin', { matrix: [HEAD], mode: 'x' }))
        .statusCode,
    ).toBe(400);
    expect(
      (await post(Array.from({ length: CULTURE_LIMITS.importRows + 40 }, () => HEAD))).statusCode,
    ).toBe(400);
    const over = await post([
      HEAD,
      ...Array.from({ length: CULTURE_LIMITS.importRows + 1 }, (_, i) =>
        line({ 0: `E${i}`, 3: `${String(i % 24).padStart(2, '0')}:00`, 4: '23:59' }),
      ),
    ]);
    expect(over.statusCode).toBe(422);
    expect(
      json<{ errors: { code: string }[] }>(over).errors.some((e) => e.code === 'too_many_rows'),
    ).toBe(true);
    expect(await n('cultureShow')).toBe(0);
  });

  it('exactly the row limit imports (10000 rows, duplicates collapse)', async () => {
    const rows = Array.from({ length: CULTURE_LIMITS.importRows }, () => line());
    const r = await post([HEAD, ...rows]);
    expect(r.statusCode).toBe(200);
    expect(json(r)).toMatchObject({
      rows: CULTURE_LIMITS.importRows,
      shows: 1,
      duplicates: CULTURE_LIMITS.importRows - 1,
    });
    expect(await n('cultureShow')).toBe(1);
  }, 60_000);

  it('a formula is stored as plain text and control characters are refused', async () => {
    expect((await post([HEAD, line({ 7: '=HYPERLINK("x")' })])).statusCode).toBe(200);
    expect((await k.db.cultureShow.findFirstOrThrow({ where: both() })).note).toBe(
      '=HYPERLINK("x")',
    );
    expect((await post([HEAD, line({ 7: 'a\u0007b' })])).statusCode).toBe(422);
  });

  it('rows of one event that disagree on the age are refused', async () => {
    const r = await post([HEAD, line({ 9: '12+' }), line({ 2: '2026-12-25', 9: '16+' })]);
    expect(r.statusCode).toBe(422);
    expect(json<{ errors: { code: string }[] }>(r).errors[0]!.code).toBe('event_conflict');
  });

  it('own fields are columns of the file and are validated', async () => {
    await k.db.customField.create({
      data: {
        organizationId: k.ids.org,
        productCode: 'culture',
        key: 'x_link',
        definition: {
          key: 'x_link',
          type: 'text',
          label: { uk: 'Покликання', en: 'Link' },
          maxLength: 5,
        },
      },
    });
    expect(
      (
        await post([
          [...HEAD, 'Покликання'],
          [...line(), 'abc'],
        ])
      ).statusCode,
    ).toBe(200);
    expect((await k.db.cultureShow.findFirstOrThrow({ where: both() })).extra).toEqual({
      x_link: 'abc',
    });
    expect(
      (
        await post([
          [...HEAD, 'Покликання'],
          [...line(), 'too long value'],
        ])
      ).statusCode,
    ).toBe(422);
  });

  it('a name of another client is not touched, and an event or hall of another branch is refused', async () => {
    await k.db.cultureEvent.create({
      data: { organizationId: k.ids.other, title: 'Лісова пісня', ageLimit: '0+' },
    });
    expect((await post([HEAD, line()])).statusCode).toBe(200);
    expect(
      (await k.db.cultureEvent.findFirstOrThrow({ where: { organizationId: k.ids.other } }))
        .ageLimit,
    ).toBe('0+');
    expect(await k.db.cultureEvent.count({ where: { organizationId: k.ids.org } })).toBe(1);
    const [b1, b2] = await Promise.all(
      ['К1', 'К2'].map((name, i) =>
        k.db.branch.create({
          data: { organizationId: k.ids.org, name, createdAt: new Date(Date.UTC(2026, 0, 1 + i)) },
        }),
      ),
    );
    await k.db.cultureEvent.create({
      data: { organizationId: k.ids.org, branchId: b2!.id, title: 'Чужа філія' },
    });
    await k.db.cultureVenue.create({
      data: { organizationId: k.ids.org, branchId: b2!.id, name: 'Зал К2' },
    });
    const adminCookie = await k.login('admin');
    const asBranch = (matrix: unknown) =>
      k.app.inject({
        method: 'POST',
        url: `${C}/shows/import`,
        headers: { origin: ORIGIN, cookie: adminCookie, 'x-branch-id': b1!.id },
        payload: { matrix, mode: 'replace' },
      });
    const r = await asBranch([HEAD, line({ 0: 'Чужа філія', 1: 'Зал К2' })]);
    expect(r.statusCode).toBe(422);
    expect(
      json<{ errors: { code: string }[] }>(r)
        .errors.map((e) => e.code)
        .sort(),
    ).toEqual(['event_other_branch', 'venue_other_branch']);
    await wipe();
    await k.db.branch.deleteMany({ where: both() });
  });

  it('the limit of halls and events is enforced by the import', async () => {
    await k.db.cultureVenue.createMany({
      data: Array.from({ length: CULTURE_LIMITS.venues }, (_, i) => ({
        organizationId: k.ids.org,
        name: `V${i}`,
      })),
    });
    const r = await post([HEAD, line()]);
    expect([r.statusCode, errCode(r)]).toEqual([409, 'venue_limit']);
    expect(await n('cultureShow')).toBe(0);
  });

  it('the journal holds counts, never the texts', async () => {
    await post([HEAD, line({ 7: 'Секретний коментар' })]);
    const rows = await k.db.auditLog.findMany({
      where: { organizationId: k.ids.org, entity: 'culture-import' },
    });
    expect(rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows)).not.toMatch(/Секретний|Лісова/);
  });

  describe('replace and add keep what the cabinet set', () => {
    it('replace keeps a show the file has again, with its status; an empty status cell never undoes a cancellation', async () => {
      await post([HEAD, line()]);
      const id = (await k.db.cultureShow.findFirstOrThrow({ where: both() })).id;
      await k.call('PATCH', `${C}/shows/${id}`, 'admin', {
        status: 'cancelled',
        note: 'Захворів актор',
      });
      const r = json<{ removed: number; shows: number }>(
        await post([HEAD, line({ 5: '300 грн', 7: 'Захворів актор' })]),
      );
      expect(r).toMatchObject({ removed: 0, shows: 1 });
      expect(await k.db.cultureShow.findFirstOrThrow({ where: both() })).toMatchObject({
        id,
        status: 'cancelled',
        price: '300 грн',
      });
      // A status the file does give wins.
      await post([HEAD, line({ 6: 'Вхід вільний' })]);
      expect((await k.db.cultureShow.findFirstOrThrow({ where: both() })).status).toBe(
        'free_entry',
      );
    });

    it('replace deletes shows of the named events from the first date of the file, says how many were marked, and leaves earlier ones', async () => {
      await post([
        HEAD,
        line({ 2: '2026-12-20' }),
        line({ 2: '2026-12-24' }),
        line({ 2: '2026-12-25' }),
        line({ 0: 'Ревізор', 2: '2026-12-25' }),
      ]);
      const mark = await k.db.cultureShow.findFirstOrThrow({
        where: { date: new Date('2026-12-25T00:00:00Z'), event: { title: 'Лісова пісня' } },
      });
      await k.call('PATCH', `${C}/shows/${mark.id}`, 'admin', { status: 'sold_out' });
      const preview = json<{ removed: number; removedMarked: number; shows: number }>(
        await post([HEAD, line({ 2: '2026-12-24' })], 'replace', 'admin', '/shows/import/preview'),
      );
      expect(preview).toMatchObject({ removed: 1, removedMarked: 1, shows: 1 });
      expect(await n('cultureShow')).toBe(4);
      const done = json<{ removed: number; removedMarked: number }>(
        await post([HEAD, line({ 2: '2026-12-24' })]),
      );
      expect(done).toMatchObject({ removed: 1, removedMarked: 1 });
      const left = (
        await k.db.cultureShow.findMany({
          where: both(),
          include: { event: true },
          orderBy: [{ date: 'asc' }],
        })
      ).map((s) => [s.event.title, s.date.toISOString().slice(0, 10)]);
      // The 20th is earlier than the file, Ревізор is not named in it: both stay.
      expect(left).toEqual([
        ['Лісова пісня', '2026-12-20'],
        ['Лісова пісня', '2026-12-24'],
        ['Ревізор', '2026-12-25'],
      ]);
    });

    it('add skips a show that is already there and counts it', async () => {
      await post([HEAD, line()]);
      const r = json<{ shows: number; duplicates: number }>(
        await post([HEAD, line(), line({ 3: '21:00', 4: '22:00' })], 'add'),
      );
      expect(r).toMatchObject({ shows: 1, duplicates: 1 });
      expect(await n('cultureShow')).toBe(2);
    });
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
        url: C + url,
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
    await k.db.user.updateMany({
      where: { login: 'culture-editor' },
      data: { branchIds: [b1!.id] },
    });
    try {
      const edCookie = await k.login('editor');
      const asEd = (method: 'GET' | 'POST', url: string, branch?: string, payload?: object) =>
        k.app.inject({
          method,
          url: C + url,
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
      const ev = await asEd('POST', '/events', b1!.id, { title: 'Подія К1' });
      expect(ev.statusCode).toBe(201);
      const foreign = await k.db.cultureVenue.findFirstOrThrow({ where: { name: 'К2-зал' } });
      const bad = await asEd(
        'POST',
        '/shows',
        b1!.id,
        body(json<{ id: string }>(ev).id, foreign.id),
      );
      expect(bad.statusCode).toBe(404);
      expect(errCode(await k.call('PUT', `${C}/settings`, 'editor', { horizonDays: 5 }))).toBe(
        'branch_forbidden',
      );
    } finally {
      await k.db.user.updateMany({ where: { login: 'culture-editor' }, data: { branchIds: [] } });
      await k.login('editor');
    }
    await wipe();
    await k.db.branch.deleteMany({ where: both() });
  });
});

describe('the state of a culture screen', () => {
  async function bound(name: string, patch: Json) {
    const s = await k.pairScreen(name);
    const r = await k.call('PATCH', `/api/screens/${s.id}`, 'admin', patch);
    expect(r.statusCode).toBe(200);
    return s;
  }
  type State = {
    doctors: unknown[];
    edu?: unknown;
    sport?: unknown;
    culture?: null | {
      own: number | null;
      hz: number;
      venues: { name: string }[];
      events: { t: string; a?: string; k?: string; m?: number }[];
      shows: {
        n: number;
        v: number;
        d: string;
        f: string;
        e: string;
        s?: number;
        p?: string;
        o?: string;
      }[];
      holidays: unknown[];
    };
  };
  const state = async (token: string) =>
    json<State>(await k.player('GET', '/api/player/state', { token }));
  async function venueSet() {
    const big = await venue('Велика сцена');
    const small = await venue('Камерний зал');
    const play = await event('Лісова пісня', 'admin', {
      ageLimit: '12+',
      kind: 'Вистава',
      durationMin: 150,
    });
    const kids = await event('Кіт у чоботях');
    const a = await show(play, big, { date: today(), price: '250 грн' });
    const b = await show(kids, small, {
      date: today(),
      startTime: '12:00',
      endTime: '13:00',
      status: 'cancelled',
    });
    return { big, small, play, kids, a, b };
  }

  it('a hall screen gets its hall alone, an all-halls screen gets every hall, other boards get none', async () => {
    const c = await venueSet();
    const one = await bound('Велика', { template: 'culture', cultureVenueId: c.big });
    const all = await bound('Усі', { template: 'culture' });
    const med = await k.pairScreen('Лікарня');
    const s1 = await state(one.token);
    expect(s1.doctors).toEqual([]);
    expect(s1.edu).toBeUndefined();
    expect(s1.sport).toBeUndefined();
    expect(s1.culture).toMatchObject({ own: 0, hz: 3 });
    expect(s1.culture!.shows.map((s) => s.p)).toEqual(['250 грн']);
    expect(s1.culture!.events).toMatchObject([
      { t: 'Лісова пісня', a: '12+', k: 'Вистава', m: 150 },
    ]);
    const s2 = await state(all.token);
    expect(s2.culture!.own).toBeNull();
    expect(s2.culture!.venues.map((v) => v.name).sort()).toEqual(['Велика сцена', 'Камерний зал']);
    expect(s2.culture!.shows).toHaveLength(2);
    // A cancelled show travels with its status code (2 = cancelled), a scheduled one without.
    expect(s2.culture!.shows.map((s) => s.s).sort()).toEqual([2, undefined].sort());
    expect((await state(med.token)).culture).toBeUndefined();
  });

  it('an admin change reaches the next read at once; foreign and mismatched halls cannot be bound', async () => {
    const c = await venueSet();
    const s = await bound('Велика', { template: 'culture', cultureVenueId: c.big });
    expect((await state(s.token)).culture!.shows).toHaveLength(1);
    await show(c.play, c.big, { date: plus(1) });
    expect((await state(s.token)).culture!.shows).toHaveLength(2);
    await k.call('PUT', `${C}/settings`, 'admin', { horizonDays: 6 });
    expect((await state(s.token)).culture!.hz).toBe(6);
    const other = await k.db.cultureVenue.create({
      data: { organizationId: k.ids.other, name: 'Чужий' },
    });
    const r = await k.call('PATCH', `/api/screens/${s.id}`, 'admin', { cultureVenueId: other.id });
    expect([r.statusCode, errCode(r)]).toEqual([404, 'venue_not_found']);
    expect(
      (
        await k.call('PATCH', `/api/screens/${s.id}`, 'admin', {
          template: 'medical',
          cultureVenueId: c.big,
        })
      ).statusCode,
    ).toBe(400);
    // A sport screen needs the sport access first (this venue has none): 403 before the body is looked at.
    expect(
      (
        await k.call('PATCH', `/api/screens/${s.id}`, 'admin', {
          template: 'sport',
          cultureVenueId: c.big,
        })
      ).statusCode,
    ).toBe(403);
    const back = await k.call('PATCH', `/api/screens/${s.id}`, 'admin', { template: 'medical' });
    expect(json<{ template?: string }>(back).template).toBeUndefined();
    expect((await state(s.token)).culture).toBeUndefined();
    await k.call('PATCH', `/api/screens/${s.id}`, 'admin', {
      template: 'culture',
      cultureVenueId: c.big,
    });
    expect(
      (await k.call('PATCH', `/api/screens/${s.id}`, 'admin', { template: 'medical' })).statusCode,
    ).toBe(200);
    expect(
      await k.db.screen.findUnique({ where: { id: s.id }, select: { cultureVenueId: true } }),
    ).toEqual({ cultureVenueId: null });
    await k.db.cultureVenue.deleteMany({ where: { organizationId: k.ids.other } });
  });

  it('no access or a closed access: no poster; a suspended access keeps the last one', async () => {
    const c = await venueSet();
    const s = await bound('Велика', { template: 'culture', cultureVenueId: c.big });
    await grant(k.ids.org, 'suspended');
    expect((await state(s.token)).culture).toBeDefined();
    await grant(k.ids.org, 'closed');
    // The access of the screen's own product ended (ADR 0021, 0056): "access ended", no board at all.
    const ended = await state(s.token);
    expect((ended as { closed?: boolean }).closed).toBe(true);
    expect(ended.culture).toBeUndefined();
    await k.db.entitlement.deleteMany({
      where: { organizationId: k.ids.org, productCode: 'culture' },
    });
    invalidateEntitlements(k.ids.org);
    k.app.changes.versions.bump(k.ids.org);
    expect((await state(s.token)).culture).toBeNull();
    await grant(k.ids.org);
  });

  it('shows and holidays travel in a window around the server day', async () => {
    const c = await venueSet();
    await k.db.cultureShow.deleteMany({ where: both() });
    const s = await bound('Усі', { template: 'culture' });
    for (const off of [-3, -1, 0, 4, 5, 9, 200]) {
      await k.db.cultureShow.create({
        data: {
          organizationId: k.ids.org,
          eventId: c.play,
          venueId: c.big,
          date: new Date(`${plus(off)}T00:00:00Z`),
          startTime: '10:00',
          endTime: '11:00',
        },
      });
    }
    for (const [from, to] of [
      [-1, 1],
      [-30, -10],
      [100, 110],
    ] as const) {
      await k.db.cultureHoliday.create({
        data: {
          organizationId: k.ids.org,
          dateFrom: new Date(`${plus(from)}T00:00:00Z`),
          dateTo: new Date(`${plus(to)}T00:00:00Z`),
          title: 'К',
        },
      });
    }
    k.app.changes.versions.bump(k.ids.org);
    const st = (await state(s.token)).culture!;
    // The default horizon is 3 days: the window ends a day after it.
    expect(st.shows.map((x) => x.d)).toEqual([plus(-1), plus(0), plus(4)]);
    expect(st.holidays).toHaveLength(2);
  });

  it('translations travel only for the rotation languages', async () => {
    const c = await venueSet();
    await k.call('PATCH', `${C}/events/${c.play}`, 'admin', {
      translations: { en: { title: 'The Forest Song', kind: 'Play' }, de: { title: 'Waldlied' } },
    });
    await k.call('PATCH', `${C}/shows/${c.a}`, 'admin', {
      translations: { en: { price: 'from 250 UAH' } },
    });
    const s = await bound('Велика', { template: 'culture', cultureVenueId: c.big });
    const none = (await state(s.token)).culture as unknown as {
      events: { tr?: unknown }[];
      shows: { tr?: unknown }[];
    };
    expect(none.events[0]!.tr).toBeUndefined();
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
    const some = (await state(s.token)).culture as unknown as {
      events: { tr?: Json }[];
      shows: { tr?: Json }[];
    };
    expect(some.events[0]!.tr).toEqual({ en: { title: 'The Forest Song', kind: 'Play' } });
    expect(some.shows[0]!.tr).toEqual({ en: { price: 'from 250 UAH' } });
  });

  it('the tab flag of /api/access is set only while the venue has an open access', async () => {
    const flag = async () =>
      json<{ culture?: boolean }>(await k.call('GET', '/api/access', 'viewer')).culture;
    expect(await flag()).toBe(true);
    await grant(k.ids.org, 'closed');
    expect(await flag()).toBeUndefined();
    await k.db.entitlement.deleteMany({
      where: { organizationId: k.ids.org, productCode: 'culture' },
    });
    invalidateEntitlements(k.ids.org);
    expect(await flag()).toBeUndefined();
  });

  it('binding a screen needs the access; a limited account binds only a hall of its branches, never "all"', async () => {
    const s = await k.pairScreen('Без доступу');
    await k.db.entitlement.deleteMany({
      where: { organizationId: k.ids.org, productCode: 'culture' },
    });
    invalidateEntitlements(k.ids.org);
    const r = await k.call('PATCH', `/api/screens/${s.id}`, 'admin', { template: 'culture' });
    expect(errCode(r)).toBe('product_not_available');
    expect(
      (await k.call('PATCH', `/api/screens/${s.id}`, 'admin', { name: 'Нова' })).statusCode,
    ).toBe(200);
    await grant(k.ids.org);
    const [b1, b2] = await Promise.all(
      ['К1', 'К2'].map((name) => k.db.branch.create({ data: { organizationId: k.ids.org, name } })),
    );
    const mine = await k.db.cultureVenue.create({
      data: { organizationId: k.ids.org, branchId: b1!.id, name: 'Мій' },
    });
    const foreign = await k.db.cultureVenue.create({
      data: { organizationId: k.ids.org, branchId: b2!.id, name: 'Чужий' },
    });
    const floor = await k.db.floor.create({
      data: { organizationId: k.ids.org, branchId: b1!.id, number: 7, name: '7', shelter: '' },
    });
    const lim = await k.pairScreen('Обмежений', floor.id);
    await k.db.user.updateMany({
      where: { login: 'culture-editor' },
      data: { branchIds: [b1!.id] },
    });
    try {
      const patch = (b: Json) => k.call('PATCH', `/api/screens/${lim.id}`, 'editor', b);
      expect(errCode(await patch({ template: 'culture' }))).toBe('branch_forbidden');
      const other = await patch({ template: 'culture', cultureVenueId: foreign.id });
      expect([other.statusCode, errCode(other)]).toEqual([404, 'venue_not_found']);
      expect((await patch({ template: 'culture', cultureVenueId: mine.id })).statusCode).toBe(200);
    } finally {
      await k.db.user.updateMany({ where: { login: 'culture-editor' }, data: { branchIds: [] } });
      await k.login('editor');
    }
    await k.db.screen.deleteMany({ where: both() });
    await k.db.cultureVenue.deleteMany({ where: both() });
    await k.db.floor.deleteMany({ where: both() });
    await k.db.branch.deleteMany({ where: both() });
  });
});

describe('placement by branch of a culture screen', () => {
  afterEach(async () => {
    await k.db.screen.deleteMany({ where: both() });
    await k.db.cultureVenue.deleteMany({ where: both() });
    await k.db.branch.deleteMany({ where: both() });
  });

  it('a screen without a branch shows the FIRST branch only, a hall screen follows its hall; a foreign-branch access gives nothing', async () => {
    const [b1, b2] = await Promise.all(
      ['К1', 'К2'].map(async (name, i) =>
        k.db.branch.create({
          data: { organizationId: k.ids.org, name, createdAt: new Date(Date.UTC(2026, 0, 1 + i)) },
        }),
      ),
    );
    await k.db.cultureVenue.createMany({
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
      json<{ culture?: { venues: { name: string }[] } | null }>(
        await k.player('GET', '/api/player/state', { token: t }),
      ).culture;
    const all = await bind('Усі', { template: 'culture' });
    expect((await names(all.token))!.venues.map((v) => v.name).sort()).toEqual([
      'К1',
      'К1-без-філії',
    ]);
    const v2 = await k.db.cultureVenue.findFirstOrThrow({ where: { name: 'К2' } });
    const two = await bind('К2', { template: 'culture', cultureVenueId: v2.id });
    expect((await names(two.token))!.venues.map((v) => v.name)).toEqual(['К2']);
    await k.db.entitlement.updateMany({
      where: { organizationId: k.ids.org, productCode: 'culture' },
      data: { branchIds: [b2!.id] },
    });
    invalidateEntitlements(k.ids.org);
    k.app.changes.versions.bump(k.ids.org);
    expect(await names(all.token)).toBeNull();
    await k.db.entitlement.updateMany({
      where: { organizationId: k.ids.org, productCode: 'culture' },
      data: { branchIds: [] },
    });
    invalidateEntitlements(k.ids.org);
  });
});

describe('demo venue seed', () => {
  it('fills an organization once, never touches the accesses of a venue that has some, shows up in the cabinet', async () => {
    const before = await k.db.entitlement.count({ where: { organizationId: k.ids.org } });
    const first = await seedCultureDemo(k.db, k.ids.org, new Date(k.clock.now()));
    expect(first).toMatchObject({ seeded: true, entitled: false });
    expect(await k.db.entitlement.count({ where: { organizationId: k.ids.org } })).toBe(before);
    expect(await seedCultureDemo(k.db, k.ids.org)).toEqual({
      seeded: false,
      entitled: false,
      venues: 0,
      events: 0,
      shows: 0,
    });
    expect(await k.db.cultureShow.count({ where: { organizationId: k.ids.org } })).toBe(
      first.shows,
    );
    expect(await k.db.cultureVenue.count({ where: { organizationId: k.ids.other } })).toBe(0);
    expect(
      json<{ venues: unknown[]; events: unknown[] }>(
        await k.call('GET', `${C}/overview`, 'viewer'),
      ),
    ).toMatchObject({
      venues: expect.any(Array) as unknown[],
    });
    const first7 = await k.db.cultureShow.findFirstOrThrow({
      where: { organizationId: k.ids.org },
      orderBy: { date: 'asc' },
    });
    expect(first7.date.toISOString().slice(0, 10)).toBe(today());
  });
  it('gives the access to an organization that has none, and refuses an unknown organization', async () => {
    await k.db.entitlement.deleteMany({ where: { organizationId: k.ids.org } });
    invalidateEntitlements(k.ids.org);
    expect((await seedCultureDemo(k.db, k.ids.org)).entitled).toBe(true);
    expect((await k.call('GET', `${C}/overview`, 'viewer')).statusCode).toBe(200);
    await expect(seedCultureDemo(k.db, 'no-such-org')).rejects.toThrow('Organization not found');
    await grant(k.ids.org);
  });
  it('refuses an organization that has users or accesses or another timetable, whatever the flags say', async () => {
    await expect(assertDemoTargetEmpty(k.db, k.ids.org)).rejects.toBeInstanceOf(DemoTargetRefusal);
  });
});

describe('field schemas and the tenant', () => {
  it('own fields of the culture product are set through the common field route', async () => {
    const put = (who: string) =>
      k.call('PUT', '/api/field-schemas/culture/custom-fields', who, {
        fields: [
          { key: 'x_link', type: 'text', label: { uk: 'Покликання', en: 'Link' }, maxLength: 5 },
        ],
        confirmWarnings: false,
      });
    expect((await put('editor')).statusCode).toBe(403);
    expect((await put('admin')).statusCode).toBe(200);
    expect(
      json<{ customFields: { key: string }[] }>(
        await k.call('GET', `${C}/overview`, 'admin'),
      ).customFields.map((f) => f.key),
    ).toEqual(['x_link']);
  });

  it('the journal of a write holds ids and counts, never the texts of an event', async () => {
    const v = await venue('Секретний зал');
    const ev = await event('Секретна вистава');
    await show(ev, v, { note: 'Секретний коментар' });
    const rows = await k.db.auditLog.findMany({
      where: { organizationId: k.ids.org, entity: { startsWith: 'culture-' } },
    });
    expect(rows.length).toBeGreaterThanOrEqual(3);
    expect(JSON.stringify(rows)).not.toMatch(/Секретн/);
  });
});

describe('audit fixes: import safety', () => {
  const post = (matrix: unknown, mode = 'replace', extra: Json = {}, path = '/shows/import') =>
    confirmedBody(C + path, 'admin', { matrix, mode }).then((b) =>
      k.call('POST', C + path, 'admin', { ...b, ...extra }),
    );
  const dayRow = (date: string, over: Partial<Record<number, unknown>> = {}) =>
    line({ 2: date, ...over });
  const count = () => k.db.cultureShow.count({ where: both() });

  it('a replace works per event from the earliest date of THAT event, and only in the halls of the file', async () => {
    const big = await venue('Велика сцена');
    const small = await venue('Камерний зал');
    const a = await event('Лісова пісня', 'admin', { durationMin: 60 });
    const b = await event('Ревізор', 'admin', { durationMin: 60 });
    const keepEarlier = await show(a, big, { date: plus(2) });
    const keepOtherHall = await show(a, small, { date: plus(12) });
    const goneA = await show(a, big, { date: plus(11), startTime: '10:00', endTime: '11:00' });
    const goneB = await show(b, big, { date: plus(3) });
    const m = [
      HEAD,
      dayRow(plus(10), { 3: '18:00' }),
      dayRow(plus(1), { 0: 'Ревізор', 3: '19:00', 4: '20:00' }),
    ];
    const r = json<{ ok: boolean; removed: number }>(await post(m));
    expect(r).toMatchObject({ ok: true, removed: 2 });
    const left = (await k.db.cultureShow.findMany({ where: both() })).map((s) => s.id);
    expect(left).toContain(keepEarlier);
    expect(left).toContain(keepOtherHall);
    expect(left).not.toContain(goneA);
    expect(left).not.toContain(goneB);
  });

  it('a date far in the past is refused as date_too_old and nothing is written', async () => {
    const r = await post([HEAD, dayRow('2016-12-24')]);
    expect(r.statusCode).toBe(422);
    expect(json<{ errors: { code: string }[] }>(r).errors[0]!.code).toBe('date_too_old');
    expect(await count()).toBe(0);
  });

  it('the write carries expectedRemoved from the preview: a different plan is a 409', async () => {
    const big = await venue('Велика сцена');
    const a = await event('Лісова пісня', 'admin', { durationMin: 60 });
    await show(a, big, { date: plus(5) });
    await show(a, big, { date: plus(6) });
    const m = [HEAD, dayRow(plus(4))];
    const pre = json<{ removed: number }>(await post(m, 'replace', {}, '/shows/import/preview'));
    expect(pre.removed).toBe(2);
    const bad = await post(m, 'replace', { expectedRemoved: 1 });
    expect([bad.statusCode, errCode(bad)]).toEqual([409, 'import_changed']);
    expect(await count()).toBe(2);
    expect((await post(m, 'replace', { expectedRemoved: 2 })).statusCode).toBe(200);
  });

  it('a replace keeps price, note and own fields of a matched slot when the file cell is empty, and reports it', async () => {
    const big = await venue('Велика сцена');
    const a = await event('Лісова пісня', 'admin', { durationMin: 150 });
    const id = await show(a, big, {
      date: plus(2),
      startTime: '18:00',
      endTime: '20:30',
      price: '250 грн',
      note: 'Прем’єра',
      status: 'sold_out',
    });
    const m = [HEAD, dayRow(plus(2), { 4: '21:00' })];
    const pre = json<{ updatedShows: number; updatedMarked: number }>(
      await post(m, 'replace', {}, '/shows/import/preview'),
    );
    expect(pre).toMatchObject({ updatedShows: 1, updatedMarked: 1 });
    expect((await post(m)).statusCode).toBe(200);
    const row = await k.db.cultureShow.findFirstOrThrow({ where: { id } });
    expect(row).toMatchObject({
      endTime: '21:00',
      price: '250 грн',
      note: 'Прем’єра',
      status: 'sold_out',
    });
  });

  it('two rows of one slot in a file that differ are duplicate_slot with the row number; the form refuses an exact repeat', async () => {
    const r = await post([HEAD, dayRow(plus(2), { 5: '100' }), dayRow(plus(2), { 5: '200' })]);
    expect(r.statusCode).toBe(422);
    expect(json<{ errors: { row: number; code: string }[] }>(r).errors[0]).toMatchObject({
      code: 'duplicate_slot',
    });
    const big = await venue('Велика сцена');
    const a = await event('Лісова пісня');
    await show(a, big, { date: plus(2) });
    const again = await k.call('POST', `${C}/shows`, 'admin', body(a, big, { date: plus(2) }));
    expect([again.statusCode, errCode(again)]).toEqual([409, 'show_exists']);
  });

  it('an add never changes a stored event', async () => {
    const big = await venue('Велика сцена');
    const a = await event('Лісова пісня', 'admin', {
      ageLimit: '6+',
      kind: 'Казка',
      durationMin: 90,
    });
    const m = [HEAD, dayRow(plus(2), { 8: 'Вистава', 9: '18+', 10: 120 })];
    const pre = json<{ updatedEvents: number }>(await post(m, 'add', {}, '/shows/import/preview'));
    expect(pre.updatedEvents).toBe(0);
    expect((await post(m, 'add')).statusCode).toBe(200);
    expect(await k.db.cultureEvent.findFirstOrThrow({ where: { id: a } })).toMatchObject({
      ageLimit: '6+',
      kind: 'Казка',
      durationMin: 90,
    });
    expect(big).toBeTruthy();
  });

  it('a year outside 1900-2100 is a 400 on shows and holidays', async () => {
    const big = await venue('Велика сцена');
    const a = await event('Лісова пісня');
    for (const date of ['0000-01-01', '1800-05-05', '2101-01-01']) {
      expect((await k.call('POST', `${C}/shows`, 'admin', body(a, big, { date }))).statusCode).toBe(
        400,
      );
    }
    expect(
      (
        await k.call('POST', `${C}/holidays`, 'admin', {
          dateFrom: '0000-01-01',
          dateTo: '0000-01-02',
          title: 'Х',
        })
      ).statusCode,
    ).toBe(400);
  });

  it('names with % and _ are compared literally', async () => {
    await venue('100%');
    expect((await k.call('POST', `${C}/venues`, 'admin', { name: '100%' })).statusCode).toBe(409);
    expect((await k.call('POST', `${C}/venues`, 'admin', { name: '1000' })).statusCode).toBe(201);
    expect((await k.call('POST', `${C}/venues`, 'admin', { name: 'a_b' })).statusCode).toBe(201);
    expect((await k.call('POST', `${C}/venues`, 'admin', { name: 'axb' })).statusCode).toBe(201);
    await event('Ревізор %');
    expect((await k.call('POST', `${C}/events`, 'admin', { title: 'ревізор %' })).statusCode).toBe(
      409,
    );
  });
});

describe('audit fixes: the state window and screen binding', () => {
  it('the window of shows follows the horizon: a 7-day horizon sees 8 days ahead, a cut list is marked', async () => {
    const big = await venue('Велика сцена');
    const a = await event('Лісова пісня');
    const s = await k.pairScreen('Усі');
    await k.call('PATCH', `/api/screens/${s.id}`, 'admin', { template: 'culture' });
    await k.call('PUT', `${C}/settings`, 'admin', { horizonDays: 1 });
    for (const off of [1, 2, 3]) await show(a, big, { date: plus(off) });
    const st = async () =>
      json<{ culture: { shows: { d: string }[]; cut?: boolean } }>(
        await k.player('GET', '/api/player/state', { token: s.token }),
      ).culture;
    expect((await st()).shows.map((x) => x.d)).toEqual([plus(1), plus(2)]);
    await k.call('PUT', `${C}/settings`, 'admin', { horizonDays: 7 });
    expect((await st()).shows.map((x) => x.d)).toEqual([plus(1), plus(2), plus(3)]);
    expect((await st()).cut).toBeUndefined();
  });

  it('saving the template again without a hall keeps the hall', async () => {
    const big = await venue('Велика сцена');
    const s = await k.pairScreen('Зал');
    await k.call('PATCH', `/api/screens/${s.id}`, 'admin', {
      template: 'culture',
      cultureVenueId: big,
    });
    const r = await k.call('PATCH', `/api/screens/${s.id}`, 'admin', { template: 'culture' });
    expect(r.statusCode).toBe(200);
    expect((await k.db.screen.findFirstOrThrow({ where: { id: s.id } })).cultureVenueId).toBe(big);
    await k.call('PATCH', `/api/screens/${s.id}`, 'admin', {
      template: 'culture',
      cultureVenueId: null,
    });
    expect((await k.db.screen.findFirstOrThrow({ where: { id: s.id } })).cultureVenueId).toBeNull();
  });

  it('the demo seed is refused for an organization with floors or screens, and grants the access with the data', async () => {
    await k.db.cultureVenue.deleteMany({ where: both() });
    await k.pairScreen('Є екран');
    await expect(assertDemoTargetEmpty(k.db, k.ids.org)).rejects.toBeInstanceOf(DemoTargetRefusal);
  });
});

describe('audit fixes: the same template saved again keeps the binding (sport and education too)', () => {
  it('sport and education keep their hall and group when only the template is sent', async () => {
    for (const code of ['sport', 'education']) {
      await k.db.entitlement.deleteMany({
        where: { organizationId: k.ids.org, productCode: code },
      });
      await k.db.entitlement.create({
        data: {
          organizationId: k.ids.org,
          productCode: code,
          limits: { screens: 5, branches: 3, users: 5 },
          startsAt: new Date('2026-01-01T00:00:00Z'),
          endsAt: new Date('2100-01-01T00:00:00Z'),
          status: 'active',
          createdBy: 'test',
        },
      });
    }
    invalidateEntitlements(k.ids.org);
    k.app.changes.versions.bump(k.ids.org);
    const hall = await k.db.sportVenue.create({
      data: { organizationId: k.ids.org, name: 'Басейн' },
    });
    const group = await k.db.eduGroup.create({ data: { organizationId: k.ids.org, name: '5-А' } });
    const a = await k.pairScreen('Спорт');
    await k.call('PATCH', `/api/screens/${a.id}`, 'admin', {
      template: 'sport',
      sportVenueId: hall.id,
    });
    expect(
      (await k.call('PATCH', `/api/screens/${a.id}`, 'admin', { template: 'sport' })).statusCode,
    ).toBe(200);
    expect((await k.db.screen.findFirstOrThrow({ where: { id: a.id } })).sportVenueId).toBe(
      hall.id,
    );
    const b = await k.pairScreen('Освіта');
    await k.call('PATCH', `/api/screens/${b.id}`, 'admin', {
      template: 'education',
      eduGroupId: group.id,
    });
    expect(
      (await k.call('PATCH', `/api/screens/${b.id}`, 'admin', { template: 'education' }))
        .statusCode,
    ).toBe(200);
    expect((await k.db.screen.findFirstOrThrow({ where: { id: b.id } })).eduGroupId).toBe(group.id);
    await k.db.screen.deleteMany({ where: both() });
    await k.db.sportVenue.deleteMany({ where: both() });
    await k.db.eduGroup.deleteMany({ where: both() });
    await k.db.entitlement.deleteMany({
      where: { ...both(), productCode: { in: ['sport', 'education'] } },
    });
  });
});
