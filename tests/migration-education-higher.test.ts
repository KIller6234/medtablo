import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import EmbeddedPostgres from 'embedded-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// ADR 0056: the university mode (three columns and their CHECKs), on a throw-away server. Additive: every earlier
// migration runs first, with data of a school, and none of it may change.
const MIGRATIONS = fileURLToPath(new URL('../apps/server/prisma/migrations/', import.meta.url));
const MIG = '20270101100000_education_higher';

let dir = '';
let pg: EmbeddedPostgres;
let client: Awaited<ReturnType<EmbeddedPostgres['getPgClient']>>;

const sql = (name: string) => readFileSync(join(MIGRATIONS, name, 'migration.sql'), 'utf8');
const q = async <T>(text: string, params: unknown[] = []) =>
  (await client.query(text, params)).rows as T[];
const ex = (text: string, params: unknown[] = []) => client.query(text, params);

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'medtablo-mig-high-'));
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

describe(`migration ${MIG}`, () => {
  it('is additive: old schools stay schools, old lessons take one bell, old screens one board', async () => {
    const all = readdirSync(MIGRATIONS)
      .filter((n) => /^\d{14}_/.test(n))
      .sort();
    expect(all).toContain(MIG);
    for (const n of all.filter((x) => x < MIG)) await client.query(sql(n));
    await ex(`INSERT INTO "Organization"("id","name","updatedAt") VALUES ('o','o',now())`);
    await ex(
      `INSERT INTO "EduGroup"("id","organizationId","name","updatedAt") VALUES ('g','o','5-A',now())`,
    );
    await ex(
      `INSERT INTO "EduLesson"("id","organizationId","groupId","weekday","lessonNumber","subject","updatedAt")
       VALUES ('l','o','g',1,14,'Math',now())`,
    );
    await ex(`INSERT INTO "EduSettings"("id","organizationId","updatedAt") VALUES ('e','o',now())`);
    await ex(
      `INSERT INTO "Screen"("id","organizationId","name","tokenHash","template","updatedAt")
       VALUES ('s','o','old','h0','education',now())`,
    );
    await client.query(sql(MIG));
    expect(await q(`SELECT "mode" FROM "EduSettings"`)).toEqual([{ mode: 'school' }]);
    expect(await q(`SELECT "span","lessonNumber" FROM "EduLesson"`)).toEqual([
      { span: 1, lessonNumber: 14 },
    ]);
    expect(await q(`SELECT "eduAllBranches" FROM "Screen"`)).toEqual([{ eduAllBranches: false }]);
  }, 120_000);

  it('refuses a kind of institution, a span and a pair the code never writes', async () => {
    await expect(ex(`UPDATE "EduSettings" SET "mode" = 'college'`)).rejects.toThrow(
      /EduSettings_mode_check/,
    );
    await ex(`UPDATE "EduSettings" SET "mode" = 'higher'`);
    const span = (n: number, k: number) =>
      ex(`UPDATE "EduLesson" SET "lessonNumber" = $1, "span" = $2`, [n, k]);
    await expect(span(1, 0)).rejects.toThrow(/EduLesson_span_check/);
    await expect(span(1, 5)).rejects.toThrow(/EduLesson_span_check/);
    // A pair that would end after bell 14 is refused even if the span is in range.
    await expect(span(14, 2)).rejects.toThrow(/EduLesson_span_check/);
    await span(13, 2);
    await span(1, 4);
  });

  it('"all corpuses" is only for an education screen without a group', async () => {
    const set = (template: string, group: string | null, all: boolean) =>
      ex(
        `UPDATE "Screen" SET "template" = $1, "eduGroupId" = $2, "eduAllBranches" = $3 WHERE "id" = 's'`,
        [template, group, all],
      );
    await expect(set('education', 'g', true)).rejects.toThrow(/Screen_eduAllBranches_check/);
    await expect(set('medical', null, true)).rejects.toThrow(/Screen_eduAllBranches_check/);
    await set('education', null, true);
    await set('medical', null, false);
  });
});
