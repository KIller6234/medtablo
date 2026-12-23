import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import EmbeddedPostgres from 'embedded-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// ADR 0051: the education tables and the two Screen columns, on a throw-away server (the shared test DB is
// already at the latest migration). Additive: the previous migrations run first, with data, and nothing of it
// may change.
const MIGRATIONS = fileURLToPath(new URL('../apps/server/prisma/migrations/', import.meta.url));
const MIG = '20261230100000_education_school';

let dir = '';
let pg: EmbeddedPostgres;
let client: Awaited<ReturnType<EmbeddedPostgres['getPgClient']>>;

const sql = (name: string) => readFileSync(join(MIGRATIONS, name, 'migration.sql'), 'utf8');
const q = async <T>(text: string, params: unknown[] = []) =>
  (await client.query(text, params)).rows as T[];

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'medtablo-mig-edu-'));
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
const NEW = ['EduBell', 'EduGroup', 'EduHoliday', 'EduLesson', 'EduSettings', 'EduSubstitution'];

describe(`migration ${MIG}`, () => {
  it('is additive: six new tables, every earlier row is kept, screens default to medical', async () => {
    const all = readdirSync(MIGRATIONS)
      .filter((n) => /^\d{14}_/.test(n))
      .sort();
    expect(all).toContain(MIG);
    for (const n of all.filter((x) => x < MIG)) await client.query(sql(n));
    await ex(`INSERT INTO "Organization"("id","name","updatedAt") VALUES ('o','o',now())`);
    await ex(`INSERT INTO "Organization"("id","name","updatedAt") VALUES ('p','p',now())`);
    await ex(
      `INSERT INTO "Screen"("id","organizationId","name","tokenHash","updatedAt") VALUES ('s0','o','old','h0',now())`,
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
    expect(await q(`SELECT "template","eduGroupId" FROM "Screen"`)).toEqual([
      { template: 'medical', eduGroupId: null },
    ]);
    expect(await q(`SELECT 1 FROM "Product" WHERE "code" = 'education'`)).toHaveLength(1);
  }, 120_000);

  it('refuses values the code never writes', async () => {
    await ex(
      `INSERT INTO "EduGroup"("id","organizationId","name","updatedAt") VALUES ('g','o','5-A',now())`,
    );
    const bell = (n: number, s: string, e: string) =>
      ex(
        `INSERT INTO "EduBell"("id","organizationId","number","startTime","endTime","updatedAt") VALUES ($1,'o',$2,$3,$4,now())`,
        [`b${n}${s}`, n, s, e],
      );
    await expect(bell(0, '08:00', '08:45')).rejects.toThrow(/EduBell_number_check/);
    await expect(bell(15, '08:00', '08:45')).rejects.toThrow(/EduBell_number_check/);
    await expect(bell(1, '8:00', '08:45')).rejects.toThrow(/EduBell_time_check/);
    await expect(bell(1, '09:00', '08:45')).rejects.toThrow(/EduBell_time_check/);
    await bell(1, '08:00', '08:45');
    const lesson = (id: string, weekday: number, n: number, week: string, extra = '{}') =>
      ex(
        `INSERT INTO "EduLesson"("id","organizationId","groupId","weekday","lessonNumber","subject","week","extra","updatedAt")
         VALUES ($1,'o','g',$2,$3,'Math',$4,$5::jsonb,now())`,
        [id, weekday, n, week, extra],
      );
    await expect(lesson('l1', 8, 1, 'all')).rejects.toThrow(/EduLesson_weekday_check/);
    await expect(lesson('l2', 1, 15, 'all')).rejects.toThrow(/EduLesson_number_check/);
    await expect(lesson('l3', 1, 1, 'weekly')).rejects.toThrow(/EduLesson_week_check/);
    await expect(lesson('l4', 1, 1, 'all', '[]')).rejects.toThrow(/EduLesson_extra_check/);
    await lesson('l5', 1, 1, 'odd');
    const holiday = (id: string, from: string, to: string) =>
      ex(
        `INSERT INTO "EduHoliday"("id","organizationId","dateFrom","dateTo","title","updatedAt") VALUES ($1,'o',$2,$3,'x',now())`,
        [id, from, to],
      );
    await expect(holiday('h1', '2027-01-10', '2027-01-09')).rejects.toThrow(
      /EduHoliday_range_check/,
    );
    await expect(holiday('h2', '2027-01-01', '2028-03-01')).rejects.toThrow(
      /EduHoliday_range_check/,
    );
    await holiday('h3', '2027-01-01', '2027-01-09');
  });

  it('keeps tenants apart: a lesson cannot point at a group of another organization', async () => {
    await expect(
      ex(
        `INSERT INTO "EduLesson"("id","organizationId","groupId","weekday","lessonNumber","subject","updatedAt")
         VALUES ('x1','p','g',1,1,'Math',now())`,
      ),
    ).rejects.toThrow(/EduLesson_groupId_organizationId_fkey/);
  });

  it('binds a screen to a group of its own organization and to the education board only', async () => {
    const screen = (id: string, org: string, template: string, group: string | null) =>
      ex(
        `INSERT INTO "Screen"("id","organizationId","name","tokenHash","template","eduGroupId","updatedAt") VALUES ($1,$2,'n',$3,$4,$5,now())`,
        [id, org, `h${id}`, template, group],
      );
    await expect(screen('s1', 'o', 'bogus', null)).rejects.toThrow(/Screen_template_check/);
    await expect(screen('s2', 'o', 'medical', 'g')).rejects.toThrow(/Screen_eduGroupId_check/);
    await expect(screen('s3', 'p', 'education', 'g')).rejects.toThrow(
      /Screen_eduGroupId_organizationId_fkey/,
    );
    await screen('s4', 'o', 'education', 'g');
    await expect(ex(`DELETE FROM "EduGroup" WHERE "id" = 'g'`)).rejects.toThrow(
      /Screen_eduGroupId_organizationId_fkey/,
    );
  });

  it('removes the lessons with their group and everything with the organization', async () => {
    await ex(`DELETE FROM "Screen" WHERE "id" = 's4'`);
    await ex(`DELETE FROM "EduGroup" WHERE "id" = 'g'`);
    expect(await q(`SELECT 1 FROM "EduLesson"`)).toHaveLength(0);
  });
});
