import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import EmbeddedPostgres from 'embedded-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// ADR 0053: the culture tables and the Screen column, on a throw-away server (the shared test DB is
// already at the latest migration). Additive: the previous migrations run first, with data, and nothing of it
// may change.
const MIGRATIONS = fileURLToPath(new URL('../apps/server/prisma/migrations/', import.meta.url));
const MIG = '20261231110000_culture_events';

let dir = '';
let pg: EmbeddedPostgres;
let client: Awaited<ReturnType<EmbeddedPostgres['getPgClient']>>;

const sql = (name: string) => readFileSync(join(MIGRATIONS, name, 'migration.sql'), 'utf8');
const q = async <T>(text: string, params: unknown[] = []) =>
  (await client.query(text, params)).rows as T[];

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'medtablo-mig-culture-'));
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
const NEW = ['CultureEvent', 'CultureHoliday', 'CultureSettings', 'CultureShow', 'CultureVenue'];

describe(`migration ${MIG}`, () => {
  it('is additive: five new tables, earlier rows are kept, the culture product stays on the list', async () => {
    const all = readdirSync(MIGRATIONS)
      .filter((n) => /^\d{14}_/.test(n))
      .sort();
    expect(all).toContain(MIG);
    // The previous migration is the sport one: this one is the next in line.
    expect(all[all.indexOf(MIG) - 1]).toBe('20261231100000_sport_training');
    for (const n of all.filter((x) => x < MIG)) await client.query(sql(n));
    await ex(`INSERT INTO "Organization"("id","name","updatedAt") VALUES ('o','o',now())`);
    await ex(`INSERT INTO "Organization"("id","name","updatedAt") VALUES ('p','p',now())`);
    await ex(
      `INSERT INTO "Screen"("id","organizationId","name","tokenHash","template","updatedAt") VALUES ('s0','o','old','h0','sport',now())`,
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
    expect(await q(`SELECT "template","cultureVenueId" FROM "Screen"`)).toEqual([
      { template: 'sport', cultureVenueId: null },
    ]);
    // The row existed already: the insert changed nothing.
    expect(await q(`SELECT "code","name","status" FROM "Product" ORDER BY "code"`)).toEqual(
      productBefore,
    );
    expect(await q(`SELECT "status" FROM "Product" WHERE "code" = 'culture'`)).toEqual([
      { status: 'draft' },
    ]);
  }, 120_000);

  it('the header of the file says how to roll it back', () => {
    const head = sql(MIG).split('\n').slice(0, 14).join('\n');
    expect(head).toMatch(/Rollback/);
    expect(head).toMatch(/DROP TABLE "CultureShow"/);
    expect(head).toMatch(/DROP COLUMN "cultureVenueId"/);
  });

  it('refuses values the code never writes', async () => {
    const venue = (id: string, cap: number | null) =>
      ex(
        `INSERT INTO "CultureVenue"("id","organizationId","name","capacity","updatedAt") VALUES ($1,'o',$1,$2,now())`,
        [id, cap],
      );
    await expect(venue('v0', 0)).rejects.toThrow(/CultureVenue_capacity_check/);
    await expect(venue('v0', 100_001)).rejects.toThrow(/CultureVenue_capacity_check/);
    await venue('v1', 450);
    await venue('v2', null);
    await expect(venue('v1', 5)).rejects.toThrow(/duplicate|pkey/);
    await expect(
      ex(
        `INSERT INTO "CultureVenue"("id","organizationId","name","updatedAt") VALUES ('v9','o','v1',now())`,
      ),
    ).rejects.toThrow(/CultureVenue_organizationId_name_key/);
    const event = (id: string, minutes: number | null) =>
      ex(
        `INSERT INTO "CultureEvent"("id","organizationId","title","durationMin","updatedAt") VALUES ($1,'o',$1,$2,now())`,
        [id, minutes],
      );
    await expect(event('e0', 0)).rejects.toThrow(/CultureEvent_duration_check/);
    await expect(event('e0', 1441)).rejects.toThrow(/CultureEvent_duration_check/);
    await event('e1', 90);
    await event('e2', null);
    const show = (
      id: string,
      s: string,
      e: string,
      status = 'scheduled',
      extra = '{}',
      event = 'e1',
    ) =>
      ex(
        `INSERT INTO "CultureShow"("id","organizationId","eventId","venueId","date","startTime","endTime","status","extra","updatedAt")
         VALUES ($1,'o',$6,'v1','2027-01-10',$2,$3,$4,$5::jsonb,now())`,
        [id, s, e, status, extra, event],
      );
    await expect(show('x', '9:00', '11:00')).rejects.toThrow(/CultureShow_time_check/);
    await expect(show('x', '10:00', '24:00')).rejects.toThrow(/CultureShow_time_check/);
    await expect(show('x', '11:00', '11:00')).rejects.toThrow(/CultureShow_time_check/);
    await expect(show('x', '12:00', '11:00')).rejects.toThrow(/CultureShow_time_check/);
    await expect(show('x', '10:00', '11:00', 'gone')).rejects.toThrow(/CultureShow_status_check/);
    await expect(show('x', '10:00', '11:00', '')).rejects.toThrow(/CultureShow_status_check/);
    await expect(show('x', '10:00', '11:00', 'scheduled', '[]')).rejects.toThrow(
      /CultureShow_extra_check/,
    );
    for (const [i, status] of [
      'scheduled',
      'sold_out',
      'cancelled',
      'moved',
      'free_entry',
    ].entries()) {
      await show(`ok${i}`, '00:00', '23:59', status);
    }
    // Translations are an object, never an array or a string.
    await expect(
      ex(`UPDATE "CultureVenue" SET "translations" = '[]'::jsonb WHERE "id" = 'v1'`),
    ).rejects.toThrow(/CultureVenue_translations_check/);
    await expect(
      ex(`UPDATE "CultureEvent" SET "translations" = '"x"'::jsonb WHERE "id" = 'e1'`),
    ).rejects.toThrow(/CultureEvent_translations_check/);
    await expect(
      ex(`UPDATE "CultureShow" SET "translations" = '[]'::jsonb WHERE "id" = 'ok0'`),
    ).rejects.toThrow(/CultureShow_translations_check/);
    const holiday = (id: string, from: string, to: string, tr = '{}') =>
      ex(
        `INSERT INTO "CultureHoliday"("id","organizationId","dateFrom","dateTo","title","translations","updatedAt") VALUES ($1,'o',$2,$3,'x',$4::jsonb,now())`,
        [id, from, to, tr],
      );
    await expect(holiday('h1', '2027-01-10', '2027-01-09')).rejects.toThrow(
      /CultureHoliday_range_check/,
    );
    await expect(holiday('h2', '2027-01-01', '2028-03-01')).rejects.toThrow(
      /CultureHoliday_range_check/,
    );
    await expect(holiday('h4', '2027-01-01', '2027-01-02', '[]')).rejects.toThrow(
      /CultureHoliday_translations_check/,
    );
    await holiday('h3', '2027-01-01', '2027-01-09');
    const settings = (id: string, org: string, n: number) =>
      ex(
        `INSERT INTO "CultureSettings"("id","organizationId","horizonDays","updatedAt") VALUES ($1,$2,$3,now())`,
        [id, org, n],
      );
    await expect(settings('c0', 'o', 0)).rejects.toThrow(/CultureSettings_horizon_check/);
    await expect(settings('c0', 'o', 8)).rejects.toThrow(/CultureSettings_horizon_check/);
    await settings('c1', 'o', 7);
    await expect(settings('c2', 'o', 3)).rejects.toThrow(/CultureSettings_organizationId_key/);
  });

  it('keeps tenants apart: nothing points at an event or a venue of another organization', async () => {
    await expect(
      ex(
        `INSERT INTO "CultureShow"("id","organizationId","eventId","venueId","date","startTime","endTime","updatedAt")
         VALUES ('y1','p','e1','v1','2027-01-10','10:00','11:00',now())`,
      ),
    ).rejects.toThrow(/CultureShow_eventId_organizationId_fkey/);
    await ex(
      `INSERT INTO "CultureVenue"("id","organizationId","name","updatedAt") VALUES ('pv','p','pv',now())`,
    );
    await ex(
      `INSERT INTO "CultureEvent"("id","organizationId","title","updatedAt") VALUES ('pe','p','pe',now())`,
    );
    await expect(
      ex(
        `INSERT INTO "CultureShow"("id","organizationId","eventId","venueId","date","startTime","endTime","updatedAt")
         VALUES ('y2','p','pe','v1','2027-01-10','10:00','11:00',now())`,
      ),
    ).rejects.toThrow(/CultureShow_venueId_organizationId_fkey/);
  });

  it('binds a screen to a hall of its own organization and to the culture board only; widened template CHECK', async () => {
    const screen = (id: string, org: string, template: string, venue: string | null) =>
      ex(
        `INSERT INTO "Screen"("id","organizationId","name","tokenHash","template","cultureVenueId","updatedAt") VALUES ($1,$2,'n',$3,$4,$5,now())`,
        [id, org, `h${id}`, template, venue],
      );
    await expect(screen('s1', 'o', 'bogus', null)).rejects.toThrow(/Screen_template_check/);
    await expect(screen('s2', 'o', 'medical', 'v1')).rejects.toThrow(/Screen_cultureVenueId_check/);
    await expect(screen('s2', 'o', 'sport', 'v1')).rejects.toThrow(/Screen_cultureVenueId_check/);
    await expect(screen('s3', 'p', 'culture', 'v1')).rejects.toThrow(
      /Screen_cultureVenueId_organizationId_fkey/,
    );
    await screen('s4', 'o', 'culture', 'v1');
    await screen('s5', 'o', 'culture', null);
    await screen('s6', 'o', 'medical', null);
    // The earlier templates still work (the CHECK was widened, not replaced).
    await screen('s7', 'o', 'education', null);
    await screen('s8', 'o', 'sport', null);
    await expect(ex(`DELETE FROM "CultureVenue" WHERE "id" = 'v1'`)).rejects.toThrow(/fkey/);
  });

  it('a hall in use is not deleted; an event takes its shows with it', async () => {
    await ex(`DELETE FROM "Screen" WHERE "id" = 's4'`);
    await expect(ex(`DELETE FROM "CultureVenue" WHERE "id" = 'v1'`)).rejects.toThrow(
      /CultureShow_venueId_organizationId_fkey/,
    );
    await ex(`DELETE FROM "CultureEvent" WHERE "id" = 'e1'`);
    expect(await q(`SELECT 1 FROM "CultureShow"`)).toHaveLength(0);
    await ex(`DELETE FROM "CultureVenue" WHERE "id" = 'v1'`);
  });
});
