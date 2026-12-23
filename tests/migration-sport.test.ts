import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import EmbeddedPostgres from 'embedded-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// ADR 0052: the sport tables and the Screen column, on a throw-away server (the shared test DB is
// already at the latest migration). Additive: the previous migrations run first, with data, and nothing of it
// may change.
const MIGRATIONS = fileURLToPath(new URL('../apps/server/prisma/migrations/', import.meta.url));
const MIG = '20261231100000_sport_training';

let dir = '';
let pg: EmbeddedPostgres;
let client: Awaited<ReturnType<EmbeddedPostgres['getPgClient']>>;

const sql = (name: string) => readFileSync(join(MIGRATIONS, name, 'migration.sql'), 'utf8');
const q = async <T>(text: string, params: unknown[] = []) =>
  (await client.query(text, params)).rows as T[];

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'medtablo-mig-sport-'));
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
  'SportChange',
  'SportHoliday',
  'SportSection',
  'SportSession',
  'SportSettings',
  'SportVenue',
];

describe(`migration ${MIG}`, () => {
  it('is additive: six new tables (one of them the settings), earlier rows are kept, the sport product is on the list', async () => {
    const all = readdirSync(MIGRATIONS)
      .filter((n) => /^\d{14}_/.test(n))
      .sort();
    expect(all).toContain(MIG);
    for (const n of all.filter((x) => x < MIG)) await client.query(sql(n));
    await ex(`INSERT INTO "Organization"("id","name","updatedAt") VALUES ('o','o',now())`);
    await ex(`INSERT INTO "Organization"("id","name","updatedAt") VALUES ('p','p',now())`);
    await ex(
      `INSERT INTO "Screen"("id","organizationId","name","tokenHash","template","updatedAt") VALUES ('s0','o','old','h0','education',now())`,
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
    await client.query(sql(MIG));
    const after = await tables();
    expect(after.filter((t) => !before.includes(t))).toEqual(NEW);
    expect(before.filter((t) => !after.includes(t))).toEqual([]);
    expect(await q(`SELECT "template","sportVenueId" FROM "Screen"`)).toEqual([
      { template: 'education', sportVenueId: null },
    ]);
    expect(await q(`SELECT "status" FROM "Product" WHERE "code" = 'sport'`)).toEqual([
      { status: 'draft' },
    ]);
  }, 120_000);

  it('refuses values the code never writes', async () => {
    const venue = (id: string, cap: number | null) =>
      ex(
        `INSERT INTO "SportVenue"("id","organizationId","name","capacity","updatedAt") VALUES ($1,'o',$1,$2,now())`,
        [id, cap],
      );
    await expect(venue('v0', 0)).rejects.toThrow(/SportVenue_capacity_check/);
    await expect(venue('v0', 10_001)).rejects.toThrow(/SportVenue_capacity_check/);
    await venue('v1', 10);
    await venue('v2', null);
    await expect(venue('v1', 5)).rejects.toThrow(/duplicate|pkey/);
    const section = (id: string, a: number | null, b: number | null) =>
      ex(
        `INSERT INTO "SportSection"("id","organizationId","name","ageMin","ageMax","updatedAt") VALUES ($1,'o',$1,$2,$3,now())`,
        [id, a, b],
      );
    await expect(section('a1', 9, 6)).rejects.toThrow(/SportSection_age_check/);
    await expect(section('a1', -1, 6)).rejects.toThrow(/SportSection_age_check/);
    await expect(section('a1', 1, 100)).rejects.toThrow(/SportSection_age_check/);
    await section('a1', 6, 9);
    await section('a2', null, 12);
    const session = (
      id: string,
      weekday: number,
      s: string,
      e: string,
      week = 'all',
      extra = '{}',
    ) =>
      ex(
        `INSERT INTO "SportSession"("id","organizationId","sectionId","venueId","weekday","startTime","endTime","week","extra","updatedAt")
         VALUES ($1,'o','a1','v1',$2,$3,$4,$5,$6::jsonb,now())`,
        [id, weekday, s, e, week, extra],
      );
    await expect(session('x', 0, '10:00', '11:00')).rejects.toThrow(/SportSession_weekday_check/);
    await expect(session('x', 8, '10:00', '11:00')).rejects.toThrow(/SportSession_weekday_check/);
    await expect(session('x', 1, '9:00', '11:00')).rejects.toThrow(/SportSession_time_check/);
    await expect(session('x', 1, '10:00', '24:00')).rejects.toThrow(/SportSession_time_check/);
    await expect(session('x', 1, '11:00', '11:00')).rejects.toThrow(/SportSession_time_check/);
    await expect(session('x', 1, '12:00', '11:00')).rejects.toThrow(/SportSession_time_check/);
    await expect(session('x', 1, '10:00', '11:00', 'weekly')).rejects.toThrow(
      /SportSession_week_check/,
    );
    await expect(session('x', 1, '10:00', '11:00', 'all', '[]')).rejects.toThrow(
      /SportSession_extra_check/,
    );
    await session('ss1', 1, '00:00', '23:59', 'odd');
    const change = (id: string, s: string, e: string, venue: string | null = null) =>
      ex(
        `INSERT INTO "SportChange"("id","organizationId","sessionId","date","venueId","startTime","endTime","updatedAt")
         VALUES ($1,'o','ss1',$2::date,$3,$4,$5,now())`,
        [id, `2027-01-0${id.length}`, venue, s, e],
      );
    await expect(change('c', '10:00', '')).rejects.toThrow(/SportChange_time_check/);
    await expect(change('c', '', '10:00')).rejects.toThrow(/SportChange_time_check/);
    await expect(change('c', '11:00', '10:00')).rejects.toThrow(/SportChange_time_check/);
    await change('c', '', '');
    await change('cc', '10:00', '11:00', 'v2');
    await expect(change('c', '', '')).rejects.toThrow(/duplicate|pkey|key/);
    // A cancelled change carries no hall, coach or time; a note is fine.
    const cancelled = (id: string, date: string, set: string) =>
      ex(
        `INSERT INTO "SportChange"("id","organizationId","sessionId","date","cancelled","note","updatedAt")
         VALUES ($1,'o','ss1',$2::date,true,'x',now())` + set,
        [id, date],
      );
    await cancelled('k1', '2027-03-01', '');
    await expect(
      ex(
        `INSERT INTO "SportChange"("id","organizationId","sessionId","date","cancelled","coach","updatedAt")
         VALUES ('k2','o','ss1','2027-03-02'::date,true,'Хтось',now())`,
      ),
    ).rejects.toThrow(/SportChange_cancelled_check/);
    await expect(
      ex(
        `INSERT INTO "SportChange"("id","organizationId","sessionId","date","cancelled","venueId","updatedAt")
         VALUES ('k3','o','ss1','2027-03-03'::date,true,'v2',now())`,
      ),
    ).rejects.toThrow(/SportChange_cancelled_check/);
    // Translations are an object, never an array or a string.
    await expect(
      ex(`UPDATE "SportVenue" SET "translations" = '[]'::jsonb WHERE "id" = 'v1'`),
    ).rejects.toThrow(/SportVenue_translations_check/);
    await expect(
      ex(`UPDATE "SportSection" SET "translations" = '"x"'::jsonb WHERE "id" = 'a1'`),
    ).rejects.toThrow(/SportSection_translations_check/);
    await expect(
      ex(`UPDATE "SportSession" SET "translations" = '[]'::jsonb WHERE "id" = 'ss1'`),
    ).rejects.toThrow(/SportSession_translations_check/);
    const holiday = (id: string, from: string, to: string) =>
      ex(
        `INSERT INTO "SportHoliday"("id","organizationId","dateFrom","dateTo","title","updatedAt") VALUES ($1,'o',$2,$3,'x',now())`,
        [id, from, to],
      );
    await expect(holiday('h1', '2027-01-10', '2027-01-09')).rejects.toThrow(
      /SportHoliday_range_check/,
    );
    await expect(holiday('h2', '2027-01-01', '2028-03-01')).rejects.toThrow(
      /SportHoliday_range_check/,
    );
    await holiday('h3', '2027-01-01', '2027-01-09');
  });

  it('keeps tenants apart: nothing points at a section, venue or session of another organization', async () => {
    await expect(
      ex(
        `INSERT INTO "SportSession"("id","organizationId","sectionId","venueId","weekday","startTime","endTime","updatedAt")
         VALUES ('y1','p','a1','v1',1,'10:00','11:00',now())`,
      ),
    ).rejects.toThrow(/SportSession_sectionId_organizationId_fkey/);
    await ex(
      `INSERT INTO "SportVenue"("id","organizationId","name","updatedAt") VALUES ('pv','p','pv',now())`,
    );
    await expect(
      ex(
        `INSERT INTO "SportChange"("id","organizationId","sessionId","date","venueId","updatedAt")
         VALUES ('y2','p','ss1','2027-02-01','pv',now())`,
      ),
    ).rejects.toThrow(/SportChange_sessionId_organizationId_fkey/);
    await expect(
      ex(
        `INSERT INTO "SportChange"("id","organizationId","sessionId","date","venueId","updatedAt")
         VALUES ('y3','o','ss1','2027-02-01','pv',now())`,
      ),
    ).rejects.toThrow(/SportChange_venueId_organizationId_fkey/);
  });

  it('binds a screen to a venue of its own organization and to the sport board only; widened template CHECK', async () => {
    const screen = (id: string, org: string, template: string, venue: string | null) =>
      ex(
        `INSERT INTO "Screen"("id","organizationId","name","tokenHash","template","sportVenueId","updatedAt") VALUES ($1,$2,'n',$3,$4,$5,now())`,
        [id, org, `h${id}`, template, venue],
      );
    await expect(screen('s1', 'o', 'bogus', null)).rejects.toThrow(/Screen_template_check/);
    await expect(screen('s2', 'o', 'medical', 'v1')).rejects.toThrow(/Screen_sportVenueId_check/);
    await expect(screen('s2', 'o', 'education', 'v1')).rejects.toThrow(/Screen_sportVenueId_check/);
    await expect(screen('s3', 'p', 'sport', 'v1')).rejects.toThrow(
      /Screen_sportVenueId_organizationId_fkey/,
    );
    await screen('s4', 'o', 'sport', 'v1');
    await screen('s5', 'o', 'sport', null);
    await screen('s6', 'o', 'medical', null);
    await expect(ex(`DELETE FROM "SportVenue" WHERE "id" = 'v1'`)).rejects.toThrow(/fkey/);
  });

  it('a venue in use is not deleted; a section takes its sessions and changes with it', async () => {
    await ex(`DELETE FROM "Screen" WHERE "id" = 's4'`);
    await expect(ex(`DELETE FROM "SportVenue" WHERE "id" = 'v1'`)).rejects.toThrow(
      /SportSession_venueId_organizationId_fkey/,
    );
    await expect(ex(`DELETE FROM "SportVenue" WHERE "id" = 'v2'`)).rejects.toThrow(
      /SportChange_venueId_organizationId_fkey/,
    );
    await ex(`DELETE FROM "SportSection" WHERE "id" = 'a1'`);
    expect(await q(`SELECT 1 FROM "SportSession"`)).toHaveLength(0);
    expect(await q(`SELECT 1 FROM "SportChange"`)).toHaveLength(0);
    await ex(`DELETE FROM "SportVenue" WHERE "id" = 'v1'`);
  });
});
