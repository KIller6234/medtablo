// Product `transport` (ADR 0054): the cabinet API, the access rules, the branches, the import and the state a
// paired transport screen gets.
import { TRANSPORT_LIMITS } from '@medtablo/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { purgeAuditLog } from '../../../../tests/support/purge-platform-audit.js';
import { invalidateEntitlements } from '../platform/entitlements/index.js';
import { errCode, makeKit, ORIGIN, type Kit } from '../screens/test-kit.js';
import { assertDemoTargetEmpty, DemoTargetRefusal, seedTransportDemo } from './demo-seed.js';

let k: Kit;
const T = '/api/transport';
type Json = Record<string, unknown>;
const both = () => ({ organizationId: { in: [k.ids.org, k.ids.other] } });
const json = <R = Json>(r: { json(): unknown }) => r.json() as R;
const today = () => new Date(k.clock.now()).toISOString().slice(0, 10);
const plus = (n: number) => new Date(k.clock.now() + n * 86_400_000).toISOString().slice(0, 10);

async function grant(
  organizationId: string,
  status: 'active' | 'suspended' | 'closed' = 'active',
  startsAt = '2026-01-01T00:00:00Z',
) {
  await k.db.entitlement.deleteMany({ where: { organizationId, productCode: 'transport' } });
  await k.db.entitlement.create({
    data: {
      organizationId,
      productCode: 'transport',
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
const stop = async (name: string, who = 'admin', extra: Json = {}) => {
  const r = await k.call('POST', `${T}/stops`, who, { name, ...extra });
  expect(r.statusCode).toBe(201);
  return json<{ id: string }>(r).id;
};
const route = async (name: string, who = 'admin', extra: Json = {}) => {
  const r = await k.call('POST', `${T}/routes`, who, { name, ...extra });
  expect(r.statusCode).toBe(201);
  return json<{ id: string }>(r).id;
};
const body = (routeId: string, stopId: string, over: Json = {}) => ({
  routeId,
  stopId,
  days: 31,
  time: '12:00',
  ...over,
});
const dep = async (routeId: string, stopId: string, over: Json = {}, who = 'admin') => {
  const r = await k.call('POST', `${T}/departures`, who, body(routeId, stopId, over));
  expect(r.statusCode, r.body).toBe(201);
  return json<{ id: string }>(r).id;
};
const HEAD = [
  'Маршрут',
  'Зупинка',
  'Платформа',
  'Дні',
  'Дата',
  'Відправлення',
  'Прибуття',
  'Стан',
  'Затримка, хв',
  'Коментар',
  'Перевізник',
  'Вид',
  'Напрямок',
];
const line = (over: Partial<Record<number, unknown>> = {}) => {
  const base: unknown[] = [
    '101',
    'Автовокзал',
    '2',
    'Пн-Пт',
    '',
    '12:30',
    '',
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
const imp = async (matrix: unknown[][], mode = 'replace', who = 'admin', extra: Json = {}) => {
  // A replace is written only against the counts of a preview (S1): preview first, as the cabinet does.
  let expected: Json = {};
  if (mode === 'replace') {
    const pre = await k.call('POST', `${T}/departures/import/preview`, who, { matrix, mode });
    const r = pre.statusCode === 200 ? (pre.json() as Record<string, number>) : {};
    expected = {
      expectedRemoved: r.removed ?? 0,
      expectedRemovedChanges: r.removedChanges ?? 0,
      expectedRemovedMarked: r.removedMarked ?? 0,
    };
  }
  return k.call('POST', `${T}/departures/import`, who, { matrix, mode, ...expected, ...extra });
};
const preview = (matrix: unknown[][], mode = 'replace', who = 'admin') =>
  k.call('POST', `${T}/departures/import/preview`, who, { matrix, mode });
const n = (model: 'transportDeparture' | 'transportRoute' | 'transportStop' | 'transportChange') =>
  (k.db[model] as unknown as { count(a: object): Promise<number> }).count({ where: both() });

async function wipe() {
  k.app.changes.versions.bump(k.ids.org);
  await k.db.screen.deleteMany({ where: both() });
  await k.db.transportChange.deleteMany({ where: both() });
  await k.db.transportDeparture.deleteMany({ where: both() });
  await k.db.transportRoute.deleteMany({ where: both() });
  await k.db.transportStop.deleteMany({ where: both() });
  await k.db.transportHoliday.deleteMany({ where: both() });
  await k.db.transportSettings.deleteMany({ where: both() });
  await k.db.customField.deleteMany({ where: both() });
  await k.db.settings.deleteMany({ where: both() });
  await k.db.language.deleteMany({ where: both() });
}

beforeAll(async () => {
  k = await makeKit({
    prefix: 'transport',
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
      where: { organizationId: k.ids.org, productCode: 'transport' },
    });
    invalidateEntitlements(k.ids.org);
    for (const [m, u] of [
      ['GET', '/overview'],
      ['POST', '/stops'],
    ] as const) {
      const r = await k.call(m, T + u, 'admin', m === 'POST' ? { name: 'x' } : undefined);
      expect(r.statusCode, u).toBe(403);
      expect(errCode(r)).toBe('product_not_available');
    }
    await grant(k.ids.org, 'closed');
    expect(errCode(await k.call('GET', `${T}/overview`, 'admin'))).toBe('access_closed');
    await grant(k.ids.org, 'suspended');
    expect((await k.call('GET', `${T}/overview`, 'admin')).statusCode).toBe(200);
    expect(errCode(await k.call('POST', `${T}/stops`, 'admin', { name: 'Вокзал' }))).toBe(
      'access_suspended',
    );
    await grant(k.ids.org, 'active', '2099-01-01T00:00:00Z');
    expect((await k.call('POST', `${T}/stops`, 'admin', { name: 'Вокзал' })).statusCode).toBe(201);
  });

  it('a returning client whose new access has not started reads, never writes', async () => {
    await k.db.entitlement.updateMany({
      where: { organizationId: k.ids.org, productCode: 'transport' },
      data: { status: 'closed', endsAt: new Date('2026-06-01T00:00:00Z') },
    });
    await k.db.entitlement.create({
      data: {
        organizationId: k.ids.org,
        productCode: 'transport',
        limits: { screens: 5, branches: 3, users: 5 },
        startsAt: new Date('2099-01-01T00:00:00Z'),
        endsAt: new Date('2100-01-01T00:00:00Z'),
        status: 'active',
        createdBy: 'test',
      },
    });
    invalidateEntitlements(k.ids.org);
    const w = await k.call('POST', `${T}/stops`, 'admin', { name: 'Нова' });
    expect(w.statusCode).toBe(403);
    expect(errCode(w)).toBe('access_not_started');
    expect((await k.call('GET', `${T}/overview`, 'admin')).statusCode).toBe(200);
  });

  it('culture and sport do not open transport', async () => {
    await k.db.entitlement.deleteMany({
      where: { organizationId: k.ids.org, productCode: 'transport' },
    });
    await k.db.entitlement.create({
      data: {
        organizationId: k.ids.org,
        productCode: 'culture',
        limits: { screens: 5, branches: 3, users: 5 },
        startsAt: new Date('2026-01-01T00:00:00Z'),
        endsAt: new Date('2100-01-01T00:00:00Z'),
        status: 'active',
        createdBy: 'test',
      },
    });
    invalidateEntitlements(k.ids.org);
    expect(errCode(await k.call('GET', `${T}/overview`, 'admin'))).toBe('product_not_available');
    expect((await k.call('GET', '/api/culture/overview', 'admin')).statusCode).toBe(200);
    await k.db.entitlement.deleteMany({
      where: { organizationId: k.ids.org, productCode: 'culture' },
    });
  });

  it('roles: viewer reads and never writes, editor writes, anonymous gets 401', async () => {
    const s = await stop('Автовокзал');
    const r = await route('101');
    const d = await dep(r, s);
    expect((await k.call('GET', `${T}/overview`)).statusCode).toBe(401);
    for (const who of ['admin', 'editor', 'viewer']) {
      for (const u of ['/overview', '/departures', '/changes', '/holidays']) {
        expect((await k.call('GET', T + u, who)).statusCode, `${who} ${u}`).toBe(200);
      }
    }
    const writes: [Parameters<Kit['call']>[0], string, unknown][] = [
      ['POST', '/stops', { name: 'x' }],
      ['PATCH', `/stops/${s}`, { name: 'y' }],
      ['DELETE', `/stops/${s}`, undefined],
      ['POST', '/routes', { name: 'x' }],
      ['PATCH', `/routes/${r}`, { name: 'y' }],
      ['DELETE', `/routes/${r}`, undefined],
      ['POST', '/departures', body(r, s)],
      ['PATCH', `/departures/${d}`, { status: 'cancelled' }],
      ['DELETE', `/departures/${d}`, undefined],
      ['POST', '/departures/import', { matrix: [HEAD] }],
      ['POST', '/departures/import/preview', { matrix: [HEAD] }],
      ['POST', '/changes', { departureId: d, date: today(), status: 'cancelled' }],
      ['POST', '/holidays', { dateFrom: '2026-12-24', dateTo: '2026-12-25', title: 'К' }],
      ['PUT', '/settings', { pageSize: 10, soonMin: 10, horizonHours: 6, groupBy: 'time' }],
    ];
    for (const [m, u, b] of writes) {
      expect((await k.call(m, T + u, 'viewer', b)).statusCode, `${m} ${u}`).toBe(403);
      expect((await k.call(m, T + u, undefined, b)).statusCode, `anon ${m} ${u}`).toBe(401);
    }
    expect(
      (await k.call('PATCH', `${T}/departures/${d}`, 'editor', { platform: '4' })).statusCode,
    ).toBe(200);
  });
});

describe('stops and routes', () => {
  it('a stop: unique name (case-insensitive, as text), trimmed, platforms, patched, never a foreign one', async () => {
    const id = await stop('  Автовокзал ', 'admin', { platforms: 6 });
    expect(errCode(await k.call('POST', `${T}/stops`, 'admin', { name: 'АВТОВОКЗАЛ' }))).toBe(
      'stop_exists',
    );
    const o = json<{ stops: { name: string; platforms: number }[] }>(
      await k.call('GET', `${T}/overview`, 'viewer'),
    );
    expect(o.stops).toMatchObject([{ name: 'Автовокзал', platforms: 6 }]);
    expect(
      (await k.call('PATCH', `${T}/stops/${id}`, 'admin', { platforms: null })).statusCode,
    ).toBe(200);
    const second = await stop('Вокзал');
    expect(
      errCode(await k.call('PATCH', `${T}/stops/${second}`, 'admin', { name: 'автовокзал' })),
    ).toBe('stop_exists');
    // the same name is no conflict with itself
    expect(
      (await k.call('PATCH', `${T}/stops/${id}`, 'admin', { name: 'Автовокзал' })).statusCode,
    ).toBe(200);
    expect((await k.call('PATCH', `${T}/stops/${id}`, 'other', { name: 'x' })).statusCode).toBe(
      404,
    );
    expect((await k.call('DELETE', `${T}/stops/${id}`, 'other')).statusCode).toBe(404);
    expect(json<{ stops: unknown[] }>(await k.call('GET', `${T}/overview`, 'other')).stops).toEqual(
      [],
    );
  });

  it('names with % and _ are compared literally, never as a pattern', async () => {
    await stop('Зупинка_1');
    expect((await k.call('POST', `${T}/stops`, 'admin', { name: 'Зупинка%' })).statusCode).toBe(
      201,
    );
    expect((await k.call('POST', `${T}/stops`, 'admin', { name: 'ЗупинкаX1' })).statusCode).toBe(
      201,
    );
    await route('№_1');
    expect((await k.call('POST', `${T}/routes`, 'admin', { name: '№%' })).statusCode).toBe(201);
  });

  it('two renames to one name at once: one wins, the other is a 409 (never a 500)', async () => {
    const a = await stop('А');
    const b = await stop('Б');
    const c = await stop('В');
    const rs = await Promise.all([
      k.call('PATCH', `${T}/stops/${a}`, 'admin', { name: 'Нова' }),
      k.call('PATCH', `${T}/stops/${b}`, 'admin', { name: 'нова' }),
    ]);
    expect(rs.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(c).toBeTruthy();
  });

  it('a stop with departures is not deleted (409), a free one is, and its screens are unbound', async () => {
    const used = await stop('Зайнята');
    const free = await stop('Вільна');
    const r = await route('101');
    await dep(r, used);
    expect(errCode(await k.call('DELETE', `${T}/stops/${used}`, 'admin'))).toBe('stop_in_use');
    const s = await k.pairScreen('Екран зупинки');
    await k.call('PATCH', `/api/screens/${s.id}`, 'admin', {
      template: 'transport',
      transportStopId: free,
    });
    expect((await k.call('DELETE', `${T}/stops/${free}`, 'admin')).statusCode).toBe(204);
    expect(
      await k.db.screen.findUnique({
        where: { id: s.id },
        select: { transportStopId: true, template: true },
      }),
    ).toEqual({ transportStopId: null, template: 'transport' });
  });

  it('a route: kind, carrier, direction, unique name; patch changes only what is sent; delete removes its departures and their changes', async () => {
    const id = await route('Київ — Львів', 'admin', {
      carrier: 'Захід-Транс',
      kind: 'train',
      destination: 'Львів',
    });
    expect(errCode(await k.call('POST', `${T}/routes`, 'admin', { name: 'київ — львів' }))).toBe(
      'route_exists',
    );
    expect(
      (await k.call('POST', `${T}/routes`, 'admin', { name: 'x', kind: 'ship' })).statusCode,
    ).toBe(400);
    const p = await k.call('PATCH', `${T}/routes/${id}`, 'admin', { destination: 'Одеса' });
    expect(json(p)).toMatchObject({
      name: 'Київ — Львів',
      carrier: 'Захід-Транс',
      kind: 'train',
      destination: 'Одеса',
    });
    const s = await stop('Вокзал');
    const d = await dep(id, s);
    await k
      .call('POST', `${T}/changes`, 'admin', { departureId: d, date: plus(0), status: 'cancelled' })
      .then(() => undefined);
    const del = (who: string, q = '?expectedDepartures=1') =>
      k.call('DELETE', `${T}/routes/${id}${q}`, who);
    expect((await del('other')).statusCode).toBe(404);
    // The confirmation names the count (S5): none, or a different one, is not a delete.
    expect((await k.call('DELETE', `${T}/routes/${id}`, 'admin')).statusCode).toBe(400);
    const wrong = await del('admin', '?expectedDepartures=5');
    expect([wrong.statusCode, wrong.json().error.code]).toEqual([409, 'route_changed']);
    expect(await n('transportDeparture')).toBe(1);
    expect((await del('admin')).statusCode).toBe(204);
    expect(await n('transportDeparture')).toBe(0);
    expect(await n('transportChange')).toBe(0);
    const log = await k.db.auditLog.findFirst({
      where: {
        organizationId: k.ids.org,
        entity: 'transport-route',
        entityId: id,
        action: { contains: 'delete' },
      },
    });
    expect(JSON.stringify(log?.after ?? log?.before ?? {})).not.toContain('Київ');
  });

  it('limits: 200 stops, 500 routes', async () => {
    await k.db.transportStop.createMany({
      data: Array.from({ length: TRANSPORT_LIMITS.stops }, (_, i) => ({
        organizationId: k.ids.org,
        name: `S${i}`,
      })),
    });
    expect(errCode(await k.call('POST', `${T}/stops`, 'admin', { name: 'ще одна' }))).toBe(
      'stop_limit',
    );
    await k.db.transportRoute.createMany({
      data: Array.from({ length: TRANSPORT_LIMITS.routes }, (_, i) => ({
        organizationId: k.ids.org,
        name: `R${i}`,
      })),
    });
    expect(errCode(await k.call('POST', `${T}/routes`, 'admin', { name: 'ще один' }))).toBe(
      'route_limit',
    );
  });
});

describe('departures', () => {
  it('create, patch, delete, long texts, statuses, own fields, never a foreign route or stop', async () => {
    const s = await stop('Автовокзал');
    const r = await route('101');
    const id = await dep(r, s, { platform: '2', arrive: '16:15', note: 'x'.repeat(120) });
    const list = json<{ items: Json[]; truncated: boolean }>(
      await k.call('GET', `${T}/departures`, 'viewer'),
    );
    expect(list.truncated).toBe(false);
    expect(list.items).toMatchObject([
      {
        id,
        routeName: '101',
        stopName: 'Автовокзал',
        platform: '2',
        days: 31,
        date: null,
        time: '12:00',
        arrive: '16:15',
        status: 'scheduled',
        delayMin: null,
      },
    ]);
    expect(
      (
        await k.call(
          'POST',
          `${T}/departures`,
          'admin',
          body(r, s, { note: 'x'.repeat(121), time: '13:00' }),
        )
      ).statusCode,
    ).toBe(400);
    expect(
      (await k.call('POST', `${T}/departures`, 'admin', body(r, s, { time: '9:00' }))).statusCode,
    ).toBe(400);
    const p = await k.call('PATCH', `${T}/departures/${id}`, 'admin', {
      status: 'delayed',
      delayMin: 25,
    });
    expect(json(p)).toMatchObject({ status: 'delayed', delayMin: 25, platform: '2' });
    // another status clears the delay by itself
    expect(
      json(await k.call('PATCH', `${T}/departures/${id}`, 'admin', { status: 'boarding' })),
    ).toMatchObject({
      status: 'boarding',
      delayMin: null,
    });
    const otherStop = await k.db.transportStop.create({
      data: { organizationId: k.ids.other, name: 'Чужа' },
    });
    const otherRoute = await k.db.transportRoute.create({
      data: { organizationId: k.ids.other, name: 'Чужий' },
    });
    for (const b of [
      body(otherRoute.id, s),
      body(r, otherStop.id),
      body('nope', s),
      body(r, 'nope'),
    ]) {
      const res = await k.call('POST', `${T}/departures`, 'admin', b);
      expect(res.statusCode).toBe(404);
    }
    expect(
      (await k.call('PATCH', `${T}/departures/${id}`, 'other', { platform: '9' })).statusCode,
    ).toBe(404);
    expect(
      (await k.call('PATCH', `${T}/departures/nope`, 'admin', { platform: '9' })).statusCode,
    ).toBe(404);
    expect((await k.call('DELETE', `${T}/departures/${id}`, 'other')).statusCode).toBe(404);
    expect((await k.call('DELETE', `${T}/departures/${id}`, 'admin')).statusCode).toBe(204);
    expect((await k.call('DELETE', `${T}/departures/${id}`, 'admin')).statusCode).toBe(404);
  });

  it('weekdays or one date, never both and never none; a delay only with the status delayed', async () => {
    const s = await stop('С');
    const r = await route('1');
    const post = (o: Json) => k.call('POST', `${T}/departures`, 'admin', body(r, s, o));
    expect((await post({ days: 0 })).statusCode).toBe(400);
    expect((await post({ days: 31, date: '2026-12-24' })).statusCode).toBe(400);
    expect((await post({ days: 0, date: '2026-12-24' })).statusCode).toBe(201);
    expect((await post({ status: 'delayed', time: '13:00' })).statusCode).toBe(400);
    expect((await post({ delayMin: 5, time: '13:00' })).statusCode).toBe(400);
    expect((await post({ status: 'delayed', delayMin: 1441, time: '13:00' })).statusCode).toBe(400);
    expect((await post({ days: 0, date: '2101-01-01', time: '14:00' })).statusCode).toBe(400);
    expect((await post({ days: 0, date: '1899-12-31', time: '14:00' })).statusCode).toBe(400);
    expect((await post({ days: 128, time: '15:00' })).statusCode).toBe(400);
    const id = json<{ id: string }>(await post({ time: '16:00' })).id;
    // a patch is checked as the row will be stored
    const patch = (o: Json) => k.call('PATCH', `${T}/departures/${id}`, 'admin', o);
    expect(errCode(await patch({ days: 0 }))).toBe('validation_error');
    expect((await patch({ days: 0, date: '2026-12-25' })).statusCode).toBe(200);
    expect(json(await patch({ days: 96 }))).toMatchObject({ days: 96, date: null });
    expect(json(await patch({ date: '2026-12-26' }))).toMatchObject({
      days: 0,
      date: '2026-12-26',
    });
    expect((await patch({ delayMin: 5 })).statusCode).toBe(400);
    expect((await patch({ status: 'delayed' })).statusCode).toBe(400);
    expect((await patch({})).statusCode).toBe(400);
  });

  it('an exact repeat of a slot is 409; the same time on other days or another platform stays allowed', async () => {
    const s = await stop('С');
    const r = await route('1');
    const id = await dep(r, s);
    expect(errCode(await k.call('POST', `${T}/departures`, 'admin', body(r, s)))).toBe(
      'departure_exists',
    );
    expect(
      (await k.call('POST', `${T}/departures`, 'admin', body(r, s, { days: 96 }))).statusCode,
    ).toBe(201);
    const other = await dep(r, s, { time: '13:00' });
    expect(
      errCode(await k.call('PATCH', `${T}/departures/${other}`, 'admin', { time: '12:00' })),
    ).toBe('departure_exists');
    expect(
      (await k.call('PATCH', `${T}/departures/${id}`, 'admin', { time: '12:00', platform: '3' }))
        .statusCode,
    ).toBe(200);
  });

  it('lists are filtered by route and stop; a cut list says so; the departure limit is enforced', async () => {
    const s1 = await stop('С1');
    const s2 = await stop('С2');
    const r1 = await route('1');
    const r2 = await route('2');
    await dep(r1, s1);
    await dep(r2, s2);
    const q = async (u: string) =>
      json<{ items: unknown[] }>(await k.call('GET', `${T}/departures${u}`, 'viewer')).items.length;
    expect(await q(`?routeId=${r1}`)).toBe(1);
    expect(await q(`?stopId=${s2}`)).toBe(1);
    expect(await q(`?stopId=${s2}&routeId=${r1}`)).toBe(0);
    expect((await k.call('GET', `${T}/departures?bogus=1`, 'viewer')).statusCode).toBe(400);
    await k.db.transportDeparture.createMany({
      data: Array.from({ length: TRANSPORT_LIMITS.listDepartures }, (_, i) => ({
        organizationId: k.ids.org,
        routeId: r1,
        stopId: s1,
        days: 1 + (i % 127),
        time: `${String(i % 24).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}`,
        platform: String(i),
      })),
    });
    const cut = json<{ items: unknown[]; truncated: boolean }>(
      await k.call('GET', `${T}/departures`, 'viewer'),
    );
    expect(cut.items).toHaveLength(TRANSPORT_LIMITS.listDepartures);
    expect(cut.truncated).toBe(true);
    await k.db.transportDeparture.createMany({
      data: Array.from({ length: TRANSPORT_LIMITS.departures }, (_, i) => ({
        organizationId: k.ids.org,
        routeId: r2,
        stopId: s2,
        days: 1 + (i % 127),
        time: '10:00',
        platform: `p${i}`,
      })),
      skipDuplicates: true,
    });
    expect(
      errCode(
        await k.call('POST', `${T}/departures`, 'admin', body(r1, s1, { time: '23:59', days: 5 })),
      ),
    ).toBe('departure_limit');
  });

  it('own fields are checked by the field schema of the operator', async () => {
    await k.db.customField.create({
      data: {
        organizationId: k.ids.org,
        productCode: 'transport',
        key: 'x_gate',
        sortOrder: 0,
        definition: {
          key: 'x_gate',
          type: 'text',
          label: { uk: 'Вихід', en: 'Gate' },
          hint: { uk: '', en: '' },
          required: false,
          showOnBoard: false,
          showInTable: true,
          maxLength: 4,
        },
      },
    });
    const s = await stop('С');
    const r = await route('1');
    expect(
      (await k.call('POST', `${T}/departures`, 'admin', body(r, s, { extra: { x_gate: 'A1' } })))
        .statusCode,
    ).toBe(201);
    expect(
      (
        await k.call(
          'POST',
          `${T}/departures`,
          'admin',
          body(r, s, { time: '13:00', extra: { x_gate: 'too long' } }),
        )
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await k.call(
          'POST',
          `${T}/departures`,
          'admin',
          body(r, s, { time: '14:00', extra: { x_other: 'v' } }),
        )
      ).statusCode,
    ).toBe(400);
  });
});

describe('changes of a date, holidays, settings', () => {
  it('a change is an upsert per departure and date, only on a day the departure runs', async () => {
    const s = await stop('С');
    const r = await route('1');
    const d = await dep(r, s, { days: 0, date: '2026-12-24' });
    const weekly = await dep(r, s, { time: '13:00', days: 1 });
    const post = (o: Json) =>
      k.call('POST', `${T}/changes`, 'admin', { departureId: d, date: '2026-12-24', ...o });
    expect((await post({})).statusCode).toBe(400);
    const first = await post({ status: 'delayed', delayMin: 20 });
    expect(first.statusCode).toBe(201);
    const second = await post({ status: 'cancelled' });
    expect(second.statusCode).toBe(200);
    expect(await n('transportChange')).toBe(1);
    expect(json(second)).toMatchObject({
      status: 'cancelled',
      delayMin: null,
      routeName: '1',
      stopName: 'С',
    });
    expect(errCode(await post({ date: '2026-12-25', status: 'cancelled' }))).toBe(
      'departure_not_on_date',
    );
    // 2026-12-28 is a Monday: the weekly departure (Mondays) runs, the one-date one does not
    expect(
      (
        await k.call('POST', `${T}/changes`, 'admin', {
          departureId: weekly,
          date: '2026-12-28',
          platform: '5',
        })
      ).statusCode,
    ).toBe(201);
    expect(
      errCode(
        await k.call('POST', `${T}/changes`, 'admin', {
          departureId: weekly,
          date: '2026-12-29',
          platform: '5',
        }),
      ),
    ).toBe('departure_not_on_date');
    expect(
      errCode(
        await k.call('POST', `${T}/changes`, 'admin', {
          departureId: 'nope',
          date: '2026-12-24',
          status: 'cancelled',
        }),
      ),
    ).toBe('departure_not_found');
    expect(
      (
        await k.call('POST', `${T}/changes`, 'other', {
          departureId: d,
          date: '2026-12-24',
          status: 'cancelled',
        })
      ).statusCode,
    ).toBe(404);
    expect((await post({ status: 'delayed' })).statusCode).toBe(400);
    expect((await post({ date: '2101-01-01', status: 'cancelled' })).statusCode).toBe(400);
    const list = json<{ items: { id: string }[]; truncated: boolean }>(
      await k.call('GET', `${T}/changes?departureId=${d}`, 'viewer'),
    );
    expect(list.items).toHaveLength(1);
    expect((await k.call('DELETE', `${T}/changes/${list.items[0]!.id}`, 'other')).statusCode).toBe(
      404,
    );
    expect((await k.call('DELETE', `${T}/changes/${list.items[0]!.id}`, 'admin')).statusCode).toBe(
      204,
    );
    expect(await n('transportChange')).toBe(1);
  });

  it('holidays: create, list, delete, limits of the range and of the year', async () => {
    const post = (o: Json) => k.call('POST', `${T}/holidays`, 'admin', { title: 'Свято', ...o });
    const ok = await post({ dateFrom: '2026-12-24', dateTo: '2026-12-26' });
    expect(ok.statusCode).toBe(201);
    expect((await post({ dateFrom: '2026-12-26', dateTo: '2026-12-24' })).statusCode).toBe(400);
    expect((await post({ dateFrom: '2026-01-01', dateTo: '2027-03-01' })).statusCode).toBe(400);
    expect((await post({ dateFrom: '1800-01-01', dateTo: '1800-01-02' })).statusCode).toBe(400);
    const list = json<{ items: { id: string; dateFrom: string }[] }>(
      await k.call('GET', `${T}/holidays`, 'viewer'),
    );
    expect(list.items).toHaveLength(1);
    expect((await k.call('DELETE', `${T}/holidays/${list.items[0]!.id}`, 'other')).statusCode).toBe(
      404,
    );
    expect((await k.call('DELETE', `${T}/holidays/${list.items[0]!.id}`, 'admin')).statusCode).toBe(
      204,
    );
  });

  it('settings are saved, validated and read back by the overview; two first saves at once do not fail', async () => {
    const put = (o: Json) => k.call('PUT', `${T}/settings`, 'admin', o);
    const full = { pageSize: 12, soonMin: 5, horizonHours: 3, groupBy: 'platform' };
    const rs = await Promise.all([put(full), put(full)]);
    expect(rs.map((r) => r.statusCode)).toEqual([200, 200]);
    expect(
      json<{ settings: Json }>(await k.call('GET', `${T}/overview`, 'viewer')).settings,
    ).toEqual(full);
    for (const bad of [
      { pageSize: 4 },
      { pageSize: 31 },
      { soonMin: 0 },
      { horizonHours: 25 },
      { groupBy: 'x' },
    ]) {
      expect((await put({ ...full, ...bad })).statusCode, JSON.stringify(bad)).toBe(400);
    }
    expect((await put({ pageSize: 10 })).statusCode).toBe(400);
  });
});

describe('import from Excel', () => {
  it('previews without writing, then creates routes, stops and departures in one go', async () => {
    const matrix = [
      HEAD,
      line({ 10: 'Захід-Транс', 11: 'Автобус', 12: 'Київ' }),
      line({ 5: '15:30', 7: 'Затримка', 8: 20 }),
      line({ 0: '7', 1: 'Ринок', 2: '', 3: '', 4: '2027-01-10', 5: '07:05' }),
    ];
    const p = json<Json>(await preview(matrix));
    expect(p).toMatchObject({
      ok: true,
      rows: 3,
      departures: 3,
      newRoutes: ['101', '7'],
      newStops: ['Автовокзал', 'Ринок'],
      removed: 0,
    });
    expect(await n('transportDeparture')).toBe(0);
    const w = await imp(matrix);
    expect(w.statusCode).toBe(200);
    expect(await n('transportDeparture')).toBe(3);
    expect(await k.db.transportRoute.findFirstOrThrow({ where: { name: '101' } })).toMatchObject({
      carrier: 'Захід-Транс',
      kind: 'bus',
      destination: 'Київ',
      organizationId: k.ids.org,
    });
    const rows = await k.db.transportDeparture.findMany({
      where: both(),
      orderBy: { time: 'asc' },
    });
    expect(
      rows.map((r) => [
        r.time,
        r.days,
        r.status,
        r.delayMin,
        r.date?.toISOString().slice(0, 10) ?? null,
      ]),
    ).toEqual([
      ['07:05', 0, 'scheduled', null, '2027-01-10'],
      ['12:30', 31, 'scheduled', null, null],
      ['15:30', 31, 'delayed', 20, null],
    ]);
    const log = await k.db.auditLog.findFirstOrThrow({
      where: { organizationId: k.ids.org, entity: 'transport-import', action: 'import' },
    });
    expect(JSON.stringify(log)).not.toContain('Автовокзал');
  });

  it('a bad row is reported by number and field and nothing is written', async () => {
    const r = await imp([HEAD, line(), line({ 3: 'будь-коли' }), line({ 5: '25:00' })]);
    expect(r.statusCode).toBe(422);
    expect(json<{ errors: Json[]; ok: boolean }>(r)).toMatchObject({
      ok: false,
      errors: [
        { row: 3, key: 'days', code: 'bad_days' },
        { row: 4, key: 'time', code: 'bad_time' },
      ],
    });
    expect(await n('transportDeparture')).toBe(0);
    expect(await n('transportRoute')).toBe(0);
  });

  it('empty, header-less, over the row limit and hostile files', async () => {
    expect(json<{ errors: { code: string }[] }>(await imp([])).errors[0]!.code).toBe('empty_file');
    expect(json<{ errors: { code: string }[] }>(await imp([HEAD])).errors[0]!.code).toBe(
      'empty_file',
    );
    expect(
      json<{ errors: { code: string }[] }>(
        await imp([
          ['a', 'b'],
          ['1', '2'],
        ]),
      ).errors[0]!.code,
    ).toBe('header_not_found');
    expect(
      (await k.call('POST', `${T}/departures/import`, 'admin', { matrix: 'x' })).statusCode,
    ).toBe(400);
    expect(
      (await k.call('POST', `${T}/departures/import`, 'admin', { matrix: [[{}]] })).statusCode,
    ).toBe(400);
    expect(
      (await k.call('POST', `${T}/departures/import`, 'admin', { matrix: [HEAD], mode: 'merge' }))
        .statusCode,
    ).toBe(400);
    expect(
      (await k.call('POST', `${T}/departures/import`, 'admin', { matrix: [HEAD], extra: 1 }))
        .statusCode,
    ).toBe(400);
    const big = Array.from({ length: TRANSPORT_LIMITS.importRows + 40 }, () => line());
    expect((await imp([HEAD, ...big])).statusCode).toBe(400);
  });

  it('exactly the row limit imports (10000 rows)', async () => {
    const rows = Array.from({ length: TRANSPORT_LIMITS.importRows }, (_, i) =>
      line({
        0: `M${i % 500}`,
        1: `S${i % 150}`,
        5: `${String(i % 24).padStart(2, '0')}:${String((i * 7) % 60).padStart(2, '0')}`,
        3: ['Пн-Пт', 'щодня', 'Сб,Нд', '1,3,5'][i % 4],
      }),
    );
    const r = await imp([HEAD, ...rows]);
    expect(r.statusCode, r.body.slice(0, 300)).toBe(200);
    const rep = json<{ departures: number; duplicates: number }>(r);
    expect(rep.departures + rep.duplicates).toBe(TRANSPORT_LIMITS.importRows);
    expect(await n('transportDeparture')).toBe(rep.departures);
  }, 120_000);

  it('a formula is stored as plain text and control characters are refused', async () => {
    expect((await imp([HEAD, line({ 9: '=1+1' })])).statusCode).toBe(200);
    expect((await k.db.transportDeparture.findFirstOrThrow({ where: both() })).note).toBe('=1+1');
    expect(
      json<{ errors: { code: string }[] }>(await imp([HEAD, line({ 9: 'a\u0007b', 5: '13:00' })]))
        .errors[0]!.code,
    ).toBe('unsafe_text');
  });

  it('rows of one route that disagree on the carrier are refused', async () => {
    const r = json<{ errors: { row: number; key: string; code: string }[] }>(
      await imp([HEAD, line({ 10: 'А' }), line({ 5: '13:00', 10: 'Б' })]),
    );
    expect(r.errors).toEqual([{ row: 3, key: 'carrier', code: 'route_conflict' }]);
  });

  it('the same slot twice with different data is duplicate_slot; a row typed twice is a duplicate', async () => {
    const r = json<{ errors: { row: number; code: string }[] }>(
      await imp([HEAD, line(), line({ 2: '3' })]),
    );
    expect(r.errors).toEqual([{ row: 3, key: 'time', code: 'duplicate_slot' }]);
    const twice = json<{ departures: number; duplicates: number }>(
      await imp([HEAD, line(), line()]),
    );
    expect(twice).toMatchObject({ departures: 1, duplicates: 1 });
  });

  it('a delay without a status is delayed; a delay beside another status is refused; delayed needs minutes', async () => {
    expect((await imp([HEAD, line({ 8: 15 })])).statusCode).toBe(200);
    expect(await k.db.transportDeparture.findFirstOrThrow({ where: both() })).toMatchObject({
      status: 'delayed',
      delayMin: 15,
    });
    const bad = json<{ errors: { code: string }[] }>(
      await imp([
        HEAD,
        line({ 5: '14:00', 7: 'Скасовано', 8: 15 }),
        line({ 5: '15:00', 7: 'Затримка' }),
      ]),
    );
    expect(bad.errors.map((e) => e.code)).toEqual(['delay_status', 'delay_required']);
  });

  it('own fields are columns of the file and are validated', async () => {
    await k.db.customField.create({
      data: {
        organizationId: k.ids.org,
        productCode: 'transport',
        key: 'x_gate',
        sortOrder: 0,
        definition: {
          key: 'x_gate',
          type: 'text',
          label: { uk: 'Вихід', en: 'Gate' },
          hint: { uk: '', en: '' },
          required: false,
          showOnBoard: false,
          showInTable: true,
          maxLength: 3,
        },
      },
    });
    expect(
      (
        await imp([
          [...HEAD, 'Вихід'],
          [...line(), 'A1'],
        ])
      ).statusCode,
    ).toBe(200);
    expect((await k.db.transportDeparture.findFirstOrThrow({ where: both() })).extra).toEqual({
      x_gate: 'A1',
    });
    const bad = json<{ errors: { key: string; code: string }[] }>(
      await imp([
        [...HEAD, 'Вихід'],
        [...line({ 5: '13:00' }), 'toolong'],
      ]),
    );
    expect(bad.errors).toEqual([{ row: 2, key: 'x_gate', code: 'too_long' }]);
  });

  it('a name of another client is not touched, and a route or stop of another branch is refused', async () => {
    await k.db.transportRoute.create({
      data: { organizationId: k.ids.other, name: '101', carrier: 'Чужий' },
    });
    expect((await imp([HEAD, line()])).statusCode).toBe(200);
    expect(
      (await k.db.transportRoute.findFirstOrThrow({ where: { organizationId: k.ids.other } }))
        .carrier,
    ).toBe('Чужий');
    expect(
      await k.db.transportRoute.count({ where: { organizationId: k.ids.org, name: '101' } }),
    ).toBe(1);
    await wipe();
    const [b1, b2] = await Promise.all(
      ['К1', 'К2'].map((name) => k.db.branch.create({ data: { organizationId: k.ids.org, name } })),
    );
    await k.db.transportRoute.create({
      data: { organizationId: k.ids.org, branchId: b2!.id, name: '101' },
    });
    await k.db.transportStop.create({
      data: { organizationId: k.ids.org, branchId: b2!.id, name: 'Автовокзал' },
    });
    const hdr = { origin: ORIGIN, cookie: await k.login('admin'), 'x-branch-id': b1!.id };
    const r = await k.app.inject({
      method: 'POST',
      url: `${T}/departures/import`,
      headers: hdr,
      payload: { matrix: [HEAD, line()], mode: 'replace' },
    });
    expect(json<{ errors: { key: string; code: string }[] }>(r).errors).toEqual([
      { row: 2, key: 'route', code: 'route_other_branch' },
      { row: 2, key: 'stop', code: 'stop_other_branch' },
    ]);
    await wipe();
    await k.db.branch.deleteMany({ where: both() });
  });

  it('the limits of routes and stops are enforced by the import', async () => {
    await k.db.transportStop.createMany({
      data: Array.from({ length: TRANSPORT_LIMITS.stops }, (_, i) => ({
        organizationId: k.ids.org,
        name: `S${i}`,
      })),
    });
    expect(errCode(await imp([HEAD, line({ 1: 'Нова зупинка' })]))).toBe('stop_limit');
  });

  it('the journal holds counts, never the texts', async () => {
    await imp([HEAD, line(), line({ 5: '13:00' })]);
    const rows = await k.db.auditLog.findMany({
      where: { organizationId: k.ids.org, entity: { startsWith: 'transport-' } },
    });
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(JSON.stringify(row.details)).not.toMatch(/Автовокзал|101/);
  });
});

describe('import: a replace never silently drops what the cabinet set', () => {
  async function seed() {
    const s1 = await stop('Автовокзал');
    const s2 = await stop('Вокзал');
    const a = await route('101');
    const b = await route('204');
    const d1 = await dep(a, s1, { time: '12:30', platform: '2' });
    const d2 = await dep(a, s1, { time: '14:00', status: 'cancelled', note: 'Рейс скасовано' });
    const d3 = await dep(a, s2, { time: '09:00' });
    const d4 = await dep(b, s1, { time: '08:00' });
    return { s1, s2, a, b, d1, d2, d3, d4 };
  }

  it('a replace is planned per route and per stop: other routes and stops stay', async () => {
    const x = await seed();
    const m = [HEAD, line({ 5: '12:30' }), line({ 5: '16:00' })];
    const p = json<{
      removed: number;
      removedMarked: number;
      removedRoutes: string[];
      departures: number;
    }>(await preview(m));
    // 14:00 (cancelled, with a note) of route 101 at the stop of the file goes; 09:00 at another stop and route 204 stay
    expect(p).toMatchObject({
      removed: 1,
      removedMarked: 1,
      removedRoutes: ['101'],
      departures: 2,
    });
    const w = await imp(m, 'replace', 'admin', { expectedRemoved: 1, expectedRemovedChanges: 0 });
    expect(w.statusCode).toBe(200);
    const left = await k.db.transportDeparture.findMany({
      where: both(),
      select: { id: true, time: true },
      orderBy: { time: 'asc' },
    });
    expect(left.map((r) => r.time)).toEqual(['08:00', '09:00', '12:30', '16:00']);
    expect(left.some((r) => r.id === x.d1)).toBe(true);
  });

  it('removedChanges counts the changes that go with a deleted departure; the write carries what the cabinet saw', async () => {
    const x = await seed();
    await k
      .call('POST', `${T}/changes`, 'admin', {
        departureId: x.d2,
        date: plus(0),
        status: 'cancelled',
      })
      .then(() => undefined);
    await k.db.transportChange.create({
      data: {
        organizationId: k.ids.org,
        departureId: x.d2,
        date: new Date(`${plus(1)}T00:00:00Z`),
        platform: '5',
      },
    });
    const m = [HEAD, line({ 5: '12:30' })];
    const p = json<{ removed: number; removedChanges: number }>(await preview(m));
    // d2 weekly (14:00) is removed with its two changes (the first change posts only on a day it runs; count what is stored)
    const stored = await n('transportChange');
    expect(p).toMatchObject({ removed: 1, removedChanges: stored });
    expect(stored).toBeGreaterThan(0);
    expect(
      errCode(await imp(m, 'replace', 'admin', { expectedRemoved: 1, expectedRemovedChanges: 0 })),
    ).toBe('import_changed');
    expect(
      errCode(
        await imp(m, 'replace', 'admin', { expectedRemoved: 0, expectedRemovedChanges: stored }),
      ),
    ).toBe('import_changed');
    expect(await n('transportDeparture')).toBe(4);
    expect(
      (await imp(m, 'replace', 'admin', { expectedRemoved: 1, expectedRemovedChanges: stored }))
        .statusCode,
    ).toBe(200);
    expect(await n('transportChange')).toBe(0);
  });

  it('a departure the file has again is kept with its changes; an empty cell never undoes a status, a note or a platform', async () => {
    const x = await seed();
    await k.db.transportChange.create({
      data: {
        organizationId: k.ids.org,
        departureId: x.d2,
        date: new Date(`${plus(1)}T00:00:00Z`),
        platform: '5',
      },
    });
    const rep = json<{ removed: number; updatedDepartures: number; updatedMarked: number }>(
      await imp([HEAD, line({ 5: '14:00', 2: '', 9: '' }), line({ 5: '12:30', 2: '' })]),
    );
    expect(rep).toMatchObject({ removed: 0, updatedDepartures: 0 });
    expect(await k.db.transportDeparture.findFirstOrThrow({ where: { id: x.d2 } })).toMatchObject({
      status: 'cancelled',
      note: 'Рейс скасовано',
    });
    expect(await k.db.transportDeparture.findFirstOrThrow({ where: { id: x.d1 } })).toMatchObject({
      platform: '2',
    });
    expect(await n('transportChange')).toBe(1);
    // a filled cell does update, and a given status wins
    const rep2 = json<{ updatedDepartures: number; updatedMarked: number }>(
      await imp([HEAD, line({ 5: '14:00', 2: '4', 7: 'Посадка' }), line({ 5: '12:30' })]),
    );
    expect(rep2).toMatchObject({ updatedDepartures: 1, updatedMarked: 1 });
    expect(await k.db.transportDeparture.findFirstOrThrow({ where: { id: x.d2 } })).toMatchObject({
      status: 'boarding',
      platform: '4',
      note: 'Рейс скасовано',
      delayMin: null,
    });
  });

  it('dated departures are replaced from the earliest dated row OF THAT ROUTE, a route without dated rows keeps its trips', async () => {
    const s = await stop('Автовокзал');
    const a = await route('101');
    const b = await route('204');
    for (const [r, date, time] of [
      [a, plus(1), '10:00'],
      [a, plus(5), '10:00'],
      [b, plus(1), '11:00'],
    ] as const) {
      await dep(r, s, { days: 0, date, time });
    }
    const m = [HEAD, line({ 3: '', 4: plus(3), 5: '10:00' })];
    const rep = json<{ removed: number }>(await imp(m));
    // 101: the trip of plus(5) is after plus(3) and goes; plus(1) is earlier and stays; 204 is not in the file
    expect(rep.removed).toBe(1);
    const left = await k.db.transportDeparture.findMany({ where: both(), select: { date: true } });
    expect(left).toHaveLength(3);
    // a weekly-only file leaves every dated trip of its route alone
    const weekly = json<{ removed: number }>(await imp([HEAD, line({ 5: '09:09' })]));
    expect(weekly.removed).toBe(0);
    expect(await n('transportDeparture')).toBe(4);
  });

  it('a one-date row older than 30 days is date_too_old and nothing is written; weekly rows are never old', async () => {
    const r = json<{ errors: { row: number; key: string; code: string }[] }>(
      await imp([HEAD, line({ 3: '', 4: plus(-40), 5: '10:00' })]),
    );
    expect(r.errors).toEqual([{ row: 2, key: 'date', code: 'date_too_old' }]);
    expect(await n('transportDeparture')).toBe(0);
    expect((await imp([HEAD, line({ 3: '', 4: plus(-5), 5: '10:00' }), line()])).statusCode).toBe(
      200,
    );
  });

  it('an add skips what is stored (counted), never changes a stored route and never deletes', async () => {
    const x = await seed();
    const rep = json<{
      duplicates: number;
      removed: number;
      updatedRoutes: number;
      departures: number;
    }>(
      await imp(
        [HEAD, line({ 5: '12:30', 10: 'Новий перевізник', 11: 'Потяг' }), line({ 5: '17:00' })],
        'add',
      ),
    );
    expect(rep).toMatchObject({ duplicates: 1, removed: 0, updatedRoutes: 0, departures: 1 });
    expect(await k.db.transportRoute.findFirstOrThrow({ where: { id: x.a } })).toMatchObject({
      carrier: '',
      kind: 'bus',
    });
    expect(await n('transportDeparture')).toBe(5);
  });

  it('a replace carries the carrier, kind and direction of the file to the stored route', async () => {
    const x = await seed();
    await imp([HEAD, line({ 10: 'Захід-Транс', 11: 'Потяг', 12: 'Львів' })]);
    expect(await k.db.transportRoute.findFirstOrThrow({ where: { id: x.a } })).toMatchObject({
      carrier: 'Захід-Транс',
      kind: 'train',
      destination: 'Львів',
    });
  });

  it('two imports at once do not lose data (one is serialized after the other)', async () => {
    const rs = await Promise.all([
      imp([HEAD, line({ 0: 'A', 5: '10:00' })]),
      imp([HEAD, line({ 0: 'B', 5: '11:00' })]),
    ]);
    expect(rs.every((r) => r.statusCode === 200 || r.statusCode === 409)).toBe(true);
    expect(await n('transportDeparture')).toBeGreaterThan(0);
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
        url: T + url,
        headers: hdr(adminCookie, branch),
        ...(payload ? { payload } : {}),
      });
    expect((await asAdmin('POST', '/stops', b1!.id, { name: 'К1-зупинка' })).statusCode).toBe(201);
    expect((await asAdmin('POST', '/stops', b2!.id, { name: 'К2-зупинка' })).statusCode).toBe(201);
    const names = async (branch: string) =>
      json<{ stops: { name: string }[] }>(await asAdmin('GET', '/overview', branch)).stops.map(
        (v) => v.name,
      );
    expect(await names(b1!.id)).toEqual(['К1-зупинка']);
    expect(await names(b2!.id)).toEqual(['К2-зупинка']);
    await k.db.user.updateMany({
      where: { login: 'transport-editor' },
      data: { branchIds: [b1!.id] },
    });
    try {
      const edCookie = await k.login('editor');
      const asEd = (method: 'GET' | 'POST', url: string, branch?: string, payload?: object) =>
        k.app.inject({
          method,
          url: T + url,
          headers: hdr(edCookie, branch),
          ...(payload ? { payload } : {}),
        });
      expect(
        json<{ stops: { name: string }[] }>(await asEd('GET', '/overview')).stops.map(
          (v) => v.name,
        ),
      ).toEqual(['К1-зупинка']);
      expect((await asEd('GET', '/overview', b2!.id)).statusCode).toBe(400);
      expect((await asEd('POST', '/stops', b2!.id, { name: 'Злам' })).statusCode).toBe(400);
      const r = await asEd('POST', '/routes', b1!.id, { name: 'Р1' });
      expect(r.statusCode).toBe(201);
      const foreign = await k.db.transportStop.findFirstOrThrow({ where: { name: 'К2-зупинка' } });
      const bad = await asEd(
        'POST',
        '/departures',
        b1!.id,
        body(json<{ id: string }>(r).id, foreign.id),
      );
      expect(bad.statusCode).toBe(404);
      expect(
        errCode(
          await k.call('PUT', `${T}/settings`, 'editor', {
            pageSize: 10,
            soonMin: 10,
            horizonHours: 6,
            groupBy: 'time',
          }),
        ),
      ).toBe('branch_forbidden');
    } finally {
      await k.db.user.updateMany({ where: { login: 'transport-editor' }, data: { branchIds: [] } });
      await k.login('editor');
    }
    await wipe();
    await k.db.branch.deleteMany({ where: both() });
  });
});

describe('the state of a transport screen', () => {
  async function bound(name: string, patch: Json) {
    const s = await k.pairScreen(name);
    const r = await k.call('PATCH', `/api/screens/${s.id}`, 'admin', patch);
    expect(r.statusCode, r.body).toBe(200);
    return s;
  }
  type State = {
    doctors: unknown[];
    edu?: unknown;
    sport?: unknown;
    culture?: unknown;
    transport?: null | {
      own: number | null;
      ps: number;
      soon: number;
      hz: number;
      g?: 1;
      cut?: true;
      stops: { name: string }[];
      routes: { name: string; c?: string; k?: number; d?: string; tr?: unknown }[];
      deps: {
        r: number;
        s: number;
        p?: string;
        w?: number;
        t?: string;
        f: string;
        a?: string;
        c?: number;
        m?: number;
        o?: string;
        tr?: unknown;
      }[];
      changes: { i: number; date: string; c?: number; m?: number; p?: string; f?: string }[];
      holidays: unknown[];
    };
  };
  const state = async (token: string) =>
    json<State>(await k.player('GET', '/api/player/state', { token }));
  async function station() {
    const main = await stop('Автовокзал');
    const rail = await stop('Вокзал');
    const a = await route('101', 'admin', {
      carrier: 'Захід-Транс',
      kind: 'train',
      destination: 'Київ',
    });
    const b = await route('204');
    const d1 = await dep(a, main, { platform: '2', arrive: '16:15' });
    const d2 = await dep(b, main, {
      time: '13:00',
      status: 'delayed',
      delayMin: 20,
      note: 'Затримка на трасі',
    });
    const d3 = await dep(b, rail, { time: '14:00', days: 0, date: plus(1) });
    return { main, rail, a, b, d1, d2, d3 };
  }

  it('a stop screen gets its stop alone, an all-stops screen gets every stop, other boards get none', async () => {
    const c = await station();
    const one = await bound('Автовокзал', { template: 'transport', transportStopId: c.main });
    const all = await bound('Усі', { template: 'transport' });
    const med = await k.pairScreen('Лікарня');
    const s1 = await state(one.token);
    expect(s1.doctors).toEqual([]);
    expect([s1.edu, s1.sport, s1.culture]).toEqual([undefined, undefined, undefined]);
    expect(s1.transport).toMatchObject({ own: 0, ps: 10, soon: 10, hz: 6 });
    expect(s1.transport!.deps).toHaveLength(2);
    expect(s1.transport!.routes).toMatchObject([
      { name: '101', c: 'Захід-Транс', k: 1, d: 'Київ' },
      { name: '204' },
    ]);
    // a delayed departure travels with its status code (3) and delay
    expect(s1.transport!.deps.find((d) => d.f === '13:00')).toMatchObject({
      c: 3,
      m: 20,
      w: 31,
      o: 'Затримка на трасі',
    });
    expect(s1.transport!.deps.find((d) => d.f === '12:00')).toMatchObject({
      p: '2',
      a: '16:15',
      w: 31,
    });
    const s2 = await state(all.token);
    expect(s2.transport!.own).toBeNull();
    expect(s2.transport!.stops.map((v) => v.name).sort()).toEqual(['Автовокзал', 'Вокзал']);
    expect(s2.transport!.deps).toHaveLength(3);
    expect(s2.transport!.deps.find((d) => d.t !== undefined)).toMatchObject({ t: plus(1) });
    expect((await state(med.token)).transport).toBeUndefined();
  });

  it('a stop screen gets no other stop name; past one-date trips are not sent (S3, P1)', async () => {
    const c = await station();
    await dep(c.a, c.main, { time: '15:00', days: 0, date: plus(-10) });
    await dep(c.a, c.rail, { time: '15:00', days: 0, date: plus(1) });
    const one = await bound('Автовокзал', { template: 'transport', transportStopId: c.main });
    const s1 = await state(one.token);
    expect(s1.transport!.stops).toEqual([expect.objectContaining({ name: 'Автовокзал' })]);
    expect(s1.transport!.own).toBe(0);
    const all = await bound('Усі', { template: 'transport' });
    const s2 = await state(all.token);
    // station(): 2 weekly + 1 tomorrow + 1 tomorrow at the rail; the one of ten days ago is not on the board
    expect(s2.transport!.deps.map((d) => d.t).filter(Boolean)).toEqual([plus(1), plus(1)]);
    expect(s2.transport!.deps).toHaveLength(4);
  });

  it('over the board limit the departures nearest to the time of day stay, not the earliest of the day (P2)', async () => {
    const st = await stop('Вокзал');
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push(await route(`M${i}`));
    // 5 routes x 1440 minutes = 7200 weekly rows; the clock of the kit reads 14:00 in Kyiv.
    await k.db.transportDeparture.createMany({
      data: ids.flatMap((routeId) =>
        Array.from({ length: 1440 }, (_, m) => ({
          organizationId: k.ids.org,
          routeId,
          stopId: st,
          days: 127,
          time: `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`,
        })),
      ),
    });
    const scr = await bound('Вокзал', { template: 'transport', transportStopId: st });
    const t = (await state(scr.token)).transport!;
    expect(t.deps).toHaveLength(TRANSPORT_LIMITS.boardDepartures);
    expect(t.cut).toBe(true);
    const times = t.deps.map((d) => d.f);
    expect(times).toContain('14:00');
    expect(times).toContain('23:59');
    expect(times).not.toContain('03:00');
  });

  it('an admin change reaches the next read at once; foreign and mismatched stops cannot be bound', async () => {
    const c = await station();
    const s = await bound('Автовокзал', { template: 'transport', transportStopId: c.main });
    expect((await state(s.token)).transport!.deps).toHaveLength(2);
    await dep(c.a, c.main, { time: '18:00' });
    expect((await state(s.token)).transport!.deps).toHaveLength(3);
    await k.call('PUT', `${T}/settings`, 'admin', {
      pageSize: 20,
      soonMin: 15,
      horizonHours: 4,
      groupBy: 'platform',
    });
    expect((await state(s.token)).transport).toMatchObject({ ps: 20, soon: 15, hz: 4, g: 1 });
    const other = await k.db.transportStop.create({
      data: { organizationId: k.ids.other, name: 'Чужа' },
    });
    const r = await k.call('PATCH', `/api/screens/${s.id}`, 'admin', { transportStopId: other.id });
    expect([r.statusCode, errCode(r)]).toEqual([404, 'stop_not_found']);
    expect(
      (
        await k.call('PATCH', `/api/screens/${s.id}`, 'admin', {
          template: 'medical',
          transportStopId: c.main,
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await k.call('PATCH', `/api/screens/${s.id}`, 'admin', {
          template: 'sport',
          transportStopId: c.main,
        })
      ).statusCode,
    ).toBe(403);
    const back = await k.call('PATCH', `/api/screens/${s.id}`, 'admin', { template: 'medical' });
    expect(json<{ template?: string }>(back).template).toBeUndefined();
    expect((await state(s.token)).transport).toBeUndefined();
    expect(
      await k.db.screen.findUnique({ where: { id: s.id }, select: { transportStopId: true } }),
    ).toEqual({ transportStopId: null });
    await k.db.transportStop.deleteMany({ where: { organizationId: k.ids.other } });
  });

  it('saving the screen again with the same template keeps its stop', async () => {
    const c = await station();
    const s = await bound('Автовокзал', { template: 'transport', transportStopId: c.main });
    expect(
      (await k.call('PATCH', `/api/screens/${s.id}`, 'admin', { template: 'transport' }))
        .statusCode,
    ).toBe(200);
    expect(
      (await k.call('PATCH', `/api/screens/${s.id}`, 'admin', { name: 'Нова назва' })).statusCode,
    ).toBe(200);
    expect(
      await k.db.screen.findUnique({ where: { id: s.id }, select: { transportStopId: true } }),
    ).toEqual({ transportStopId: c.main });
  });

  it('no access or a closed access: no board; a suspended access keeps the last one', async () => {
    const c = await station();
    const s = await bound('Автовокзал', { template: 'transport', transportStopId: c.main });
    await grant(k.ids.org, 'suspended');
    expect((await state(s.token)).transport).toBeDefined();
    await grant(k.ids.org, 'closed');
    // The access of the screen's own product ended (ADR 0021, 0056): "access ended", no board at all.
    const ended = await state(s.token);
    expect((ended as { closed?: boolean }).closed).toBe(true);
    expect(ended.transport).toBeUndefined();
    await k.db.entitlement.deleteMany({
      where: { organizationId: k.ids.org, productCode: 'transport' },
    });
    invalidateEntitlements(k.ids.org);
    k.app.changes.versions.bump(k.ids.org);
    expect((await state(s.token)).transport).toBeNull();
    await grant(k.ids.org);
  });

  it('changes and holidays travel in a window around the server day', async () => {
    const c = await station();
    const s = await bound('Усі', { template: 'transport' });
    for (const off of [-5, -2, 0, 4, 5, 30]) {
      await k.db.transportChange.create({
        data: {
          organizationId: k.ids.org,
          departureId: c.d1,
          date: new Date(`${plus(off)}T00:00:00Z`),
          platform: '9',
        },
      });
    }
    for (const [from, to] of [
      [-1, 1],
      [-30, -10],
      [100, 110],
    ] as const) {
      await k.db.transportHoliday.create({
        data: {
          organizationId: k.ids.org,
          dateFrom: new Date(`${plus(from)}T00:00:00Z`),
          dateTo: new Date(`${plus(to)}T00:00:00Z`),
          title: 'К',
        },
      });
    }
    k.app.changes.versions.bump(k.ids.org);
    const st = (await state(s.token)).transport!;
    expect(st.changes.map((x) => x.date)).toEqual([plus(-2), plus(0), plus(4)]);
    expect(st.holidays).toHaveLength(2);
  });

  it('translations travel only for the rotation languages', async () => {
    const c = await station();
    await k.call('PATCH', `${T}/routes/${c.a}`, 'admin', {
      translations: { en: { name: 'Kyiv line', destination: 'Kyiv' }, de: { name: 'Linie' } },
    });
    await k.call('PATCH', `${T}/departures/${c.d2}`, 'admin', {
      translations: { en: { note: 'Delay on the road' } },
    });
    const s = await bound('Усі', { template: 'transport' });
    const none = (await state(s.token)).transport!;
    expect(none.routes[0]!.tr).toBeUndefined();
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
    const some = (await state(s.token)).transport!;
    expect(some.routes.find((r) => r.name === '101')!.tr).toEqual({
      en: { name: 'Kyiv line', destination: 'Kyiv' },
    });
    expect(some.deps.find((d) => d.o)!.tr).toEqual({ en: { note: 'Delay on the road' } });
  });

  it('the list is cut at the limit of the board and says so', async () => {
    const x = await stop('С');
    const r = await route('1');
    await k.db.transportDeparture.createMany({
      data: Array.from({ length: TRANSPORT_LIMITS.boardDepartures + 5 }, (_, i) => ({
        organizationId: k.ids.org,
        routeId: r,
        stopId: x,
        days: 1 + (i % 127),
        time: `${String(i % 24).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}`,
        platform: `p${i}`,
      })),
    });
    const s = await bound('Усі', { template: 'transport' });
    const st = (await state(s.token)).transport!;
    expect(st.deps).toHaveLength(TRANSPORT_LIMITS.boardDepartures);
    expect(st.cut).toBe(true);
  }, 120_000);

  it('the tab flag of /api/access is set only while the operator has an open access', async () => {
    const flag = async () =>
      json<{ transport?: boolean }>(await k.call('GET', '/api/access', 'viewer')).transport;
    expect(await flag()).toBe(true);
    await grant(k.ids.org, 'closed');
    expect(await flag()).toBeUndefined();
    await k.db.entitlement.deleteMany({
      where: { organizationId: k.ids.org, productCode: 'transport' },
    });
    invalidateEntitlements(k.ids.org);
    expect(await flag()).toBeUndefined();
  });

  it('binding a screen needs the access; a limited account binds only a stop of its branches, never "all"', async () => {
    const s = await k.pairScreen('Без доступу');
    await k.db.entitlement.deleteMany({
      where: { organizationId: k.ids.org, productCode: 'transport' },
    });
    invalidateEntitlements(k.ids.org);
    expect(
      errCode(await k.call('PATCH', `/api/screens/${s.id}`, 'admin', { template: 'transport' })),
    ).toBe('product_not_available');
    expect(
      (await k.call('PATCH', `/api/screens/${s.id}`, 'admin', { name: 'Нова' })).statusCode,
    ).toBe(200);
    await grant(k.ids.org);
    const [b1, b2] = await Promise.all(
      ['К1', 'К2'].map((name) => k.db.branch.create({ data: { organizationId: k.ids.org, name } })),
    );
    const mine = await k.db.transportStop.create({
      data: { organizationId: k.ids.org, branchId: b1!.id, name: 'Моя' },
    });
    const foreign = await k.db.transportStop.create({
      data: { organizationId: k.ids.org, branchId: b2!.id, name: 'Чужа' },
    });
    const floor = await k.db.floor.create({
      data: { organizationId: k.ids.org, branchId: b1!.id, number: 7, name: '7', shelter: '' },
    });
    const lim = await k.pairScreen('Обмежений', floor.id);
    await k.db.user.updateMany({
      where: { login: 'transport-editor' },
      data: { branchIds: [b1!.id] },
    });
    try {
      const patch = (b: Json) => k.call('PATCH', `/api/screens/${lim.id}`, 'editor', b);
      expect(errCode(await patch({ template: 'transport' }))).toBe('branch_forbidden');
      const other = await patch({ template: 'transport', transportStopId: foreign.id });
      expect([other.statusCode, errCode(other)]).toEqual([404, 'stop_not_found']);
      expect((await patch({ template: 'transport', transportStopId: mine.id })).statusCode).toBe(
        200,
      );
    } finally {
      await k.db.user.updateMany({ where: { login: 'transport-editor' }, data: { branchIds: [] } });
      await k.login('editor');
    }
    await k.db.screen.deleteMany({ where: both() });
    await k.db.transportStop.deleteMany({ where: both() });
    await k.db.floor.deleteMany({ where: both() });
    await k.db.branch.deleteMany({ where: both() });
  });
});

describe('placement by branch of a transport screen', () => {
  afterEach(async () => {
    await k.db.screen.deleteMany({ where: both() });
    await k.db.transportStop.deleteMany({ where: both() });
    await k.db.branch.deleteMany({ where: both() });
  });

  it('a screen without a branch shows the FIRST branch only, a stop screen follows its stop; a foreign-branch access gives nothing', async () => {
    const [b1, b2] = await Promise.all(
      ['К1', 'К2'].map(async (name, i) =>
        k.db.branch.create({
          data: { organizationId: k.ids.org, name, createdAt: new Date(Date.UTC(2026, 0, 1 + i)) },
        }),
      ),
    );
    await k.db.transportStop.createMany({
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
      json<{ transport?: { stops: { name: string }[] } | null }>(
        await k.player('GET', '/api/player/state', { token: t }),
      ).transport;
    const all = await bind('Усі', { template: 'transport' });
    expect((await names(all.token))!.stops.map((v) => v.name).sort()).toEqual([
      'К1',
      'К1-без-філії',
    ]);
    const v2 = await k.db.transportStop.findFirstOrThrow({ where: { name: 'К2' } });
    const two = await bind('К2', { template: 'transport', transportStopId: v2.id });
    expect((await names(two.token))!.stops.map((v) => v.name)).toEqual(['К2']);
    await k.db.entitlement.updateMany({
      where: { organizationId: k.ids.org, productCode: 'transport' },
      data: { branchIds: [b2!.id] },
    });
    invalidateEntitlements(k.ids.org);
    k.app.changes.versions.bump(k.ids.org);
    expect(await names(all.token)).toBeNull();
    await k.db.entitlement.updateMany({
      where: { organizationId: k.ids.org, productCode: 'transport' },
      data: { branchIds: [] },
    });
    invalidateEntitlements(k.ids.org);
  });
});

describe('demo station seed', () => {
  async function emptyOrg() {
    await k.db.entitlement.deleteMany({ where: { organizationId: k.ids.org } });
    await k.db.user.updateMany({ where: { organizationId: k.ids.org }, data: {} });
    invalidateEntitlements(k.ids.org);
  }

  it('refuses an organization that has users or accesses or timetable rows, whatever the flags say, and writes nothing', async () => {
    await expect(assertDemoTargetEmpty(k.db, k.ids.org)).rejects.toBeInstanceOf(DemoTargetRefusal);
    await expect(seedTransportDemo(k.db, k.ids.org)).rejects.toBeInstanceOf(DemoTargetRefusal);
    expect(await n('transportStop')).toBe(0);
    await expect(seedTransportDemo(k.db, 'no-such-org')).rejects.toThrow('Organization not found');
  });

  it('fills an empty organization once, with the access in the same transaction, and shows up in the cabinet', async () => {
    const org = (await k.db.organization.create({ data: { name: 'transport demo org' } })).id;
    try {
      await assertDemoTargetEmpty(k.db, org);
      const first = await seedTransportDemo(k.db, org, new Date(k.clock.now()));
      expect(first).toMatchObject({ seeded: true, entitled: true, stops: 3, routes: 6 });
      expect(first.departures).toBeGreaterThanOrEqual(15);
      expect(
        await k.db.entitlement.count({ where: { organizationId: org, productCode: 'transport' } }),
      ).toBe(1);
      expect(await k.db.transportDeparture.count({ where: { organizationId: org } })).toBe(
        first.departures,
      );
      // a second run changes nothing
      expect(await seedTransportDemo(k.db, org)).toEqual({
        seeded: false,
        entitled: false,
        stops: 0,
        routes: 0,
        departures: 0,
      });
      expect(await k.db.transportStop.count({ where: { organizationId: k.ids.other } })).toBe(0);
      const statuses = await k.db.transportDeparture.findMany({
        where: { organizationId: org },
        select: { status: true, delayMin: true },
      });
      expect(new Set(statuses.map((s) => s.status))).toEqual(
        new Set(['scheduled', 'delayed', 'cancelled', 'boarding']),
      );
      expect(statuses.filter((s) => s.status === 'delayed').every((s) => s.delayMin !== null)).toBe(
        true,
      );
    } finally {
      await k.db.transportDeparture.deleteMany({ where: { organizationId: org } });
      await k.db.transportRoute.deleteMany({ where: { organizationId: org } });
      await k.db.transportStop.deleteMany({ where: { organizationId: org } });
      await k.db.entitlement.deleteMany({ where: { organizationId: org } });
      await k.db.auditLog.deleteMany({ where: { organizationId: org } });
      await k.db.organization.deleteMany({ where: { id: org } });
    }
    void emptyOrg;
  });

  it('two runs at once seed once', async () => {
    const org = (await k.db.organization.create({ data: { name: 'transport demo race' } })).id;
    try {
      const rs = await Promise.allSettled([
        seedTransportDemo(k.db, org),
        seedTransportDemo(k.db, org),
      ]);
      expect(await k.db.transportStop.count({ where: { organizationId: org } })).toBe(3);
      expect(await k.db.entitlement.count({ where: { organizationId: org } })).toBe(1);
      expect(rs.filter((r) => r.status === 'fulfilled').length).toBeGreaterThanOrEqual(1);
    } finally {
      await k.db.transportDeparture.deleteMany({ where: { organizationId: org } });
      await k.db.transportRoute.deleteMany({ where: { organizationId: org } });
      await k.db.transportStop.deleteMany({ where: { organizationId: org } });
      await k.db.entitlement.deleteMany({ where: { organizationId: org } });
      await k.db.organization.deleteMany({ where: { id: org } });
    }
  });
});

describe('field schemas and the journal', () => {
  it('own fields of the transport product are set through the common field route', async () => {
    const own = {
      key: 'x_gate',
      type: 'text',
      label: { uk: 'Вихід', en: 'Gate' },
      hint: { uk: '', en: '' },
      required: false,
      showOnBoard: false,
      showInTable: true,
      maxLength: 10,
    };
    const put = await k.call('PUT', '/api/field-schemas/transport/custom-fields', 'admin', {
      fields: [own],
      confirmWarnings: false,
    });
    expect(put.statusCode, put.body).toBe(200);
    expect(
      json<{ customFields: { key: string }[] }>(
        await k.call('GET', `${T}/overview`, 'viewer'),
      ).customFields.map((f) => f.key),
    ).toEqual(['x_gate']);
  });

  it('the journal of a write holds ids and counts, never the texts of a route', async () => {
    const r = await route('Секретний маршрут');
    await k.call('PATCH', `${T}/routes/${r}`, 'admin', { destination: 'Невідоме місце' });
    const rows = await k.db.auditLog.findMany({
      where: { organizationId: k.ids.org, entity: 'transport-route' },
    });
    expect(rows.length).toBeGreaterThanOrEqual(2);
    for (const row of rows) expect(JSON.stringify(row)).not.toMatch(/Секретний|Невідоме/);
  });
});
