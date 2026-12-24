import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import EmbeddedPostgres from 'embedded-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// ADR 0054: the transport tables and the Screen column, on a throw-away server (the shared test DB is
// already at the latest migration). Additive: the previous migrations run first, with data, and nothing of it
// may change.
const MIGRATIONS = fileURLToPath(new URL('../apps/server/prisma/migrations/', import.meta.url));
const MIG = '20261231120000_transport_departures';

let dir = '';
let pg: EmbeddedPostgres;
let client: Awaited<ReturnType<EmbeddedPostgres['getPgClient']>>;

const sql = (name: string) => readFileSync(join(MIGRATIONS, name, 'migration.sql'), 'utf8');
const q = async <T>(text: string, params: unknown[] = []) =>
  (await client.query(text, params)).rows as T[];

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'medtablo-mig-transport-'));
  pg = new EmbeddedPostgres({
    databaseDir: dir,
    user: 'medtablo',
    password: 'medtablo',
    port: 40000 + Math.floor(Math.random() * 10000),
    persistent: false,
    onLog: () => {},
    onError: () => {},
  });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('mig');
  client = pg.getPgClient('mig');
  await client.connect();
}, 120_000);
afterAll(async () => {
  await client?.end().catch(() => {});
  await pg?.stop().catch(() => {});
  if (dir) rmSync(dir, { recursive: true, force: true });
}, 60_000);

const ex = (text: string, params: unknown[] = []) => client.query(text, params);
const NEW = [
  'TransportChange',
  'TransportDeparture',
  'TransportHoliday',
  'TransportRoute',
  'TransportSettings',
  'TransportStop',
];

describe(`migration ${MIG}`, () => {
  it('is additive: six new tables, earlier rows are kept, the transport product stays on the list', async () => {
    const all = readdirSync(MIGRATIONS)
      .filter((n) => /^\d{14}_/.test(n))
      .sort();
    expect(all).toContain(MIG);
    // The previous migration is the culture one: this one is the next in line.
    expect(all[all.indexOf(MIG) - 1]).toBe('20261231110000_culture_events');
    for (const n of all.filter((x) => x < MIG)) await client.query(sql(n));
    await ex(`INSERT INTO "Organization"("id","name","updatedAt") VALUES ('o','o',now())`);
    await ex(`INSERT INTO "Organization"("id","name","updatedAt") VALUES ('p','p',now())`);
    await ex(
      `INSERT INTO "Screen"("id","organizationId","name","tokenHash","template","updatedAt") VALUES ('s0','o','old','h0','culture',now())`,
    );
    const tables = async () =>
      (
        await q<{ table_name: string }>(
          `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`,
        )
      )
        .map((r) => r.table_name)
        .sort();
    const before = await tables();
    const productBefore = await q(`SELECT "code","name","status" FROM "Product" ORDER BY "code"`);
    await client.query(sql(MIG));
    const after = await tables();
    expect(after.filter((t) => !before.includes(t))).toEqual(NEW);
    expect(before.filter((t) => !after.includes(t))).toEqual([]);
    expect(await q(`SELECT "template","transportStopId" FROM "Screen"`)).toEqual([
      { template: 'culture', transportStopId: null },
    ]);
    expect(await q(`SELECT "code","name","status" FROM "Product" ORDER BY "code"`)).toEqual(
      productBefore,
    );
    expect(await q(`SELECT "status" FROM "Product" WHERE "code" = 'transport'`)).toEqual([
      { status: 'draft' },
    ]);
  }, 120_000);

  it('the header of the file says how to roll it back, without a DELETE of the catalogue row', () => {
    const text = sql(MIG);
    const head = text.split('\n').slice(0, 14).join('\n');
    expect(head).toMatch(/Rollback/);
    expect(head).toMatch(/DROP TABLE "TransportChange"/);
    expect(head).toMatch(/DROP COLUMN "transportStopId"/);
    expect(head).not.toMatch(/DELETE FROM/);
  });

  it('refuses values the code never writes', async () => {
    const stop = (id: string, platforms: number | null) =>
      ex(
        `INSERT INTO "TransportStop"("id","organizationId","name","platforms","updatedAt") VALUES ($1,'o',$1,$2,now())`,
        [id, platforms],
      );
    await expect(stop('s1', 0)).rejects.toThrow(/TransportStop_platforms_check/);
    await expect(stop('s1', 100)).rejects.toThrow(/TransportStop_platforms_check/);
    await stop('s1', 6);
    await stop('s2', null);
    await expect(
      ex(
        `INSERT INTO "TransportStop"("id","organizationId","name","updatedAt") VALUES ('s9','o','s1',now())`,
      ),
    ).rejects.toThrow(/TransportStop_organizationId_name_key/);
    await expect(
      ex(`UPDATE "TransportStop" SET "translations" = '[]'::jsonb WHERE "id" = 's1'`),
    ).rejects.toThrow(/TransportStop_translations_check/);
    const route = (id: string, kind: string) =>
      ex(
        `INSERT INTO "TransportRoute"("id","organizationId","name","kind","updatedAt") VALUES ($1,'o',$1,$2,now())`,
        [id, kind],
      );
    await expect(route('r0', 'ship')).rejects.toThrow(/TransportRoute_kind_check/);
    for (const [i, k] of ['bus', 'train', 'tram', 'metro', 'other'].entries())
      await route(`r${i + 1}`, k);
    await expect(
      ex(`UPDATE "TransportRoute" SET "translations" = '"x"'::jsonb WHERE "id" = 'r1'`),
    ).rejects.toThrow(/TransportRoute_translations_check/);

    const dep = (
      id: string,
      o: {
        time?: string;
        arrive?: string;
        status?: string;
        delay?: number | null;
        days?: number;
        date?: string | null;
        extra?: string;
      } = {},
    ) =>
      ex(
        `INSERT INTO "TransportDeparture"("id","organizationId","routeId","stopId","days","date","time","arrive","status","delayMin","extra","updatedAt")
         VALUES ($1,'o','r1','s1',$2,$3,$4,$5,$6,$7,$8::jsonb,now())`,
        [
          id,
          o.days ?? 31,
          o.date ?? null,
          o.time ?? '12:00',
          o.arrive ?? '',
          o.status ?? 'scheduled',
          o.delay ?? null,
          o.extra ?? '{}',
        ],
      );
    for (const time of ['9:00', '24:00', '12:60', '']) {
      await expect(dep('x', { time }), time).rejects.toThrow(/TransportDeparture_time_check/);
    }
    await expect(dep('x', { arrive: '25:00' })).rejects.toThrow(/TransportDeparture_time_check/);
    await expect(dep('x', { status: 'gone' })).rejects.toThrow(/TransportDeparture_status_check/);
    await expect(dep('x', { status: '' })).rejects.toThrow(/TransportDeparture_status_check/);
    await expect(dep('x', { days: 0 })).rejects.toThrow(/TransportDeparture_days_check/);
    await expect(dep('x', { days: 128 })).rejects.toThrow(/TransportDeparture_days_check/);
    await expect(dep('x', { days: -1 })).rejects.toThrow(/TransportDeparture_days_check/);
    await expect(dep('x', { days: 31, date: '2027-01-10' })).rejects.toThrow(
      /TransportDeparture_days_check/,
    );
    await expect(dep('x', { days: 0, date: '1899-12-31' })).rejects.toThrow(
      /TransportDeparture_date_check/,
    );
    await expect(dep('x', { days: 0, date: '2101-01-01' })).rejects.toThrow(
      /TransportDeparture_date_check/,
    );
    await expect(dep('x', { status: 'delayed' })).rejects.toThrow(/TransportDeparture_delay_check/);
    await expect(dep('x', { delay: 5 })).rejects.toThrow(/TransportDeparture_delay_check/);
    await expect(dep('x', { status: 'delayed', delay: 0 })).rejects.toThrow(
      /TransportDeparture_delay_check/,
    );
    await expect(dep('x', { status: 'delayed', delay: 1441 })).rejects.toThrow(
      /TransportDeparture_delay_check/,
    );
    await expect(dep('x', { extra: '[]' })).rejects.toThrow(/TransportDeparture_extra_check/);
    for (const [i, status] of [
      'scheduled',
      'boarding',
      'departed',
      'cancelled',
      'arrived',
    ].entries()) {
      await dep(`ok${i}`, { status, time: '00:00', arrive: '23:59' });
    }
    await dep('d1', { status: 'delayed', delay: 1440 });
    await dep('once', { days: 0, date: '2027-01-10' });
    await expect(
      ex(`UPDATE "TransportDeparture" SET "translations" = '[]'::jsonb WHERE "id" = 'ok0'`),
    ).rejects.toThrow(/TransportDeparture_translations_check/);

    const change = (
      id: string,
      o: {
        dep?: string;
        date?: string;
        status?: string;
        delay?: number | null;
        platform?: string;
        time?: string;
        note?: string;
      } = {},
    ) =>
      ex(
        `INSERT INTO "TransportChange"("id","organizationId","departureId","date","status","delayMin","platform","time","note","updatedAt")
         VALUES ($1,'o',$2,$3,$4,$5,$6,$7,$8,now())`,
        [
          id,
          o.dep ?? 'ok0',
          o.date ?? '2027-01-10',
          o.status ?? 'scheduled',
          o.delay ?? null,
          o.platform ?? '',
          o.time ?? '',
          o.note ?? '',
        ],
      );
    await expect(change('c0')).rejects.toThrow(/TransportChange_something_check/);
    await expect(change('c0', { status: 'bogus' })).rejects.toThrow(/TransportChange_status_check/);
    await expect(change('c0', { time: '9:99' })).rejects.toThrow(/TransportChange_time_check/);
    await expect(change('c0', { status: 'delayed' })).rejects.toThrow(
      /TransportChange_delay_check/,
    );
    await expect(change('c0', { platform: '2', delay: 5 })).rejects.toThrow(
      /TransportChange_delay_check/,
    );
    await expect(change('c0', { status: 'cancelled', date: '1800-01-01' })).rejects.toThrow(
      /TransportChange_date_check/,
    );
    await change('c1', { status: 'cancelled' });
    await expect(change('c2', { platform: '3' })).rejects.toThrow(
      /TransportChange_departureId_date_key/,
    );
    await change('c3', { platform: '3', date: '2027-01-11' });
    await change('c4', { status: 'delayed', delay: 20, date: '2027-01-12' });

    const holiday = (id: string, from: string, to: string, tr = '{}') =>
      ex(
        `INSERT INTO "TransportHoliday"("id","organizationId","dateFrom","dateTo","title","translations","updatedAt") VALUES ($1,'o',$2,$3,'x',$4::jsonb,now())`,
        [id, from, to, tr],
      );
    await expect(holiday('h1', '2027-01-10', '2027-01-09')).rejects.toThrow(
      /TransportHoliday_range_check/,
    );
    await expect(holiday('h2', '2027-01-01', '2028-03-01')).rejects.toThrow(
      /TransportHoliday_range_check/,
    );
    await expect(holiday('h4', '2027-01-01', '2027-01-02', '[]')).rejects.toThrow(
      /TransportHoliday_translations_check/,
    );
    await expect(holiday('h5', '1800-01-01', '1800-01-02')).rejects.toThrow(
      /TransportHoliday_dates_check/,
    );
    await holiday('h3', '2027-01-01', '2027-01-09');

    const settings = (id: string, org: string, p: number, s: number, h: number, g = 'time') =>
      ex(
        `INSERT INTO "TransportSettings"("id","organizationId","pageSize","soonMin","horizonHours","groupBy","updatedAt") VALUES ($1,$2,$3,$4,$5,$6,now())`,
        [id, org, p, s, h, g],
      );
    await expect(settings('t0', 'o', 4, 10, 6)).rejects.toThrow(/TransportSettings_page_check/);
    await expect(settings('t0', 'o', 31, 10, 6)).rejects.toThrow(/TransportSettings_page_check/);
    await expect(settings('t0', 'o', 10, 0, 6)).rejects.toThrow(/TransportSettings_soon_check/);
    await expect(settings('t0', 'o', 10, 61, 6)).rejects.toThrow(/TransportSettings_soon_check/);
    await expect(settings('t0', 'o', 10, 10, 0)).rejects.toThrow(/TransportSettings_horizon_check/);
    await expect(settings('t0', 'o', 10, 10, 25)).rejects.toThrow(
      /TransportSettings_horizon_check/,
    );
    await expect(settings('t0', 'o', 10, 10, 6, 'route')).rejects.toThrow(
      /TransportSettings_group_check/,
    );
    await settings('t1', 'o', 30, 60, 24, 'platform');
    await expect(settings('t2', 'o', 10, 10, 6)).rejects.toThrow(
      /TransportSettings_organizationId_key/,
    );
  });

  it('keeps tenants apart: nothing points at a route or a stop of another organization', async () => {
    await expect(
      ex(
        `INSERT INTO "TransportDeparture"("id","organizationId","routeId","stopId","days","time","updatedAt")
         VALUES ('y1','p','r1','s1',1,'10:00',now())`,
      ),
    ).rejects.toThrow(/TransportDeparture_routeId_organizationId_fkey/);
    await ex(
      `INSERT INTO "TransportStop"("id","organizationId","name","updatedAt") VALUES ('ps','p','ps',now())`,
    );
    await ex(
      `INSERT INTO "TransportRoute"("id","organizationId","name","updatedAt") VALUES ('pr','p','pr',now())`,
    );
    await expect(
      ex(
        `INSERT INTO "TransportDeparture"("id","organizationId","routeId","stopId","days","time","updatedAt")
         VALUES ('y2','p','pr','s1',1,'10:00',now())`,
      ),
    ).rejects.toThrow(/TransportDeparture_stopId_organizationId_fkey/);
    await expect(
      ex(
        `INSERT INTO "TransportChange"("id","organizationId","departureId","date","status","updatedAt")
         VALUES ('y3','p','ok0','2027-02-01','cancelled',now())`,
      ),
    ).rejects.toThrow(/TransportChange_departureId_organizationId_fkey/);
  });

  it('binds a screen to a stop of its own organization and to the transport board only; widened template CHECK', async () => {
    const screen = (id: string, org: string, template: string, stop: string | null) =>
      ex(
        `INSERT INTO "Screen"("id","organizationId","name","tokenHash","template","transportStopId","updatedAt") VALUES ($1,$2,'n',$3,$4,$5,now())`,
        [id, org, `h${id}`, template, stop],
      );
    await expect(screen('t1', 'o', 'bogus', null)).rejects.toThrow(/Screen_template_check/);
    await expect(screen('t2', 'o', 'medical', 's1')).rejects.toThrow(
      /Screen_transportStopId_check/,
    );
    await expect(screen('t2', 'o', 'culture', 's1')).rejects.toThrow(
      /Screen_transportStopId_check/,
    );
    await expect(screen('t3', 'p', 'transport', 's1')).rejects.toThrow(
      /Screen_transportStopId_organizationId_fkey/,
    );
    await screen('t4', 'o', 'transport', 's1');
    await screen('t5', 'o', 'transport', null);
    // The earlier templates still work (the CHECK was widened, not replaced).
    for (const [i, t] of ['medical', 'education', 'sport', 'culture'].entries())
      await screen(`e${i}`, 'o', t, null);
    await expect(ex(`DELETE FROM "TransportStop" WHERE "id" = 's1'`)).rejects.toThrow(/fkey/);
  });

  it('a stop in use is not deleted; a route takes its departures and their changes with it', async () => {
    await ex(`DELETE FROM "Screen" WHERE "id" = 't4'`);
    await expect(ex(`DELETE FROM "TransportStop" WHERE "id" = 's1'`)).rejects.toThrow(
      /TransportDeparture_stopId_organizationId_fkey/,
    );
    expect((await q(`SELECT 1 FROM "TransportChange"`)).length).toBeGreaterThan(0);
    await ex(`DELETE FROM "TransportRoute" WHERE "id" = 'r1'`);
    expect(await q(`SELECT 1 FROM "TransportDeparture" WHERE "routeId" = 'r1'`)).toHaveLength(0);
    expect(await q(`SELECT 1 FROM "TransportChange"`)).toHaveLength(0);
    await ex(`DELETE FROM "TransportStop" WHERE "id" = 's1'`);
  });
});
