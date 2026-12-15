import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import EmbeddedPostgres from 'embedded-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// ADR 0030 (R2.3): Floor.branchId / Doctor.branchId and the backfill, on a throw-away server (the
// shared test DB is already at the latest migration).
const MIGRATIONS = fileURLToPath(new URL('../apps/server/prisma/migrations/', import.meta.url));
const SCHEMA = '20261215120000_floor_doctor_branch';
const BACKFILL = '20261215120100_floor_doctor_branch_backfill';

let dir = '';
let pg: EmbeddedPostgres;
let client: Awaited<ReturnType<EmbeddedPostgres['getPgClient']>>;

const sql = (name: string) => readFileSync(join(MIGRATIONS, name, 'migration.sql'), 'utf8');
const q = async <T>(text: string, params: unknown[] = []) =>
  (await client.query(text, params)).rows as T[];

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'medtablo-mig-pg-'));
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

const org = (id: string) =>
  q(`INSERT INTO "Organization"("id","name","updatedAt") VALUES ($1,$1,now())`, [id]);
const branch = (id: string, orgId: string, createdAt: string) =>
  q(
    `INSERT INTO "Branch"("id","organizationId","name","createdAt","updatedAt") VALUES ($1,$2,$1,$3,now())`,
    [id, orgId, createdAt],
  );
const floor = (id: string, orgId: string, n: number) =>
  q(`INSERT INTO "Floor"("id","organizationId","number","updatedAt") VALUES ($1,$2,$3,now())`, [
    id,
    orgId,
    n,
  ]);
const doctor = (id: string, orgId: string, floorId: string | null) =>
  q(
    `INSERT INTO "Doctor"("id","organizationId","floorId","spec","name","hours","updatedAt")
     VALUES ($1,$2,$3,'s','n','[]'::jsonb,now())`,
    [id, orgId, floorId],
  );
const branchOf = async (table: 'Floor' | 'Doctor') =>
  Object.fromEntries(
    (
      await q<{ id: string; branchId: string | null }>(`SELECT "id","branchId" FROM "${table}"`)
    ).map((r) => [r.id, r.branchId]),
  );

describe(`migrations ${SCHEMA} and ${BACKFILL}`, () => {
  it('adds nullable columns, assigns the first branch, creates nothing, and is idempotent', async () => {
    const all = readdirSync(MIGRATIONS)
      .filter((n) => /^\d{14}_/.test(n))
      .sort();
    expect(all).toContain(SCHEMA);
    expect(all.indexOf(BACKFILL)).toBe(all.indexOf(SCHEMA) + 1);
    for (const n of all.filter((x) => x < SCHEMA)) await client.query(sql(n));

    // Data "as in production": a clinic with two branches (the older one is first), a clinic with
    // one branch, a clinic with none, and a doctor without a floor.
    await org('two');
    await org('one');
    await org('none');
    await branch('two-newer', 'two', '2026-12-10T10:00:00Z');
    await branch('two-first', 'two', '2026-12-01T10:00:00Z');
    await branch('one-b', 'one', '2026-12-05T10:00:00Z');
    for (const [id, o, n] of [
      ['f-two-1', 'two', 1],
      ['f-two-2', 'two', 2],
      ['f-one-1', 'one', 1],
      ['f-none-1', 'none', 1],
    ] as const) {
      await floor(id, o, n);
    }
    await doctor('d-two-a', 'two', 'f-two-1');
    await doctor('d-two-nofloor', 'two', null);
    await doctor('d-one-a', 'one', 'f-one-1');
    await doctor('d-none-a', 'none', 'f-none-1');
    const counts = async () =>
      (
        await q<{ f: number; d: number; b: number }>(
          `SELECT (SELECT count(*) FROM "Floor")::int f, (SELECT count(*) FROM "Doctor")::int d,
                  (SELECT count(*) FROM "Branch")::int b`,
        )
      )[0];
    const before = await counts();

    await client.query(sql(SCHEMA));
    // After the schema step alone nothing is assigned yet.
    expect(Object.values(await branchOf('Floor')).every((b) => b === null)).toBe(true);
    expect(Object.values(await branchOf('Doctor')).every((b) => b === null)).toBe(true);

    await client.query(sql(BACKFILL));
    expect(await branchOf('Floor')).toEqual({
      'f-two-1': 'two-first',
      'f-two-2': 'two-first',
      'f-one-1': 'one-b',
      'f-none-1': null,
    });
    expect(await branchOf('Doctor')).toEqual({
      'd-two-a': 'two-first',
      'd-two-nofloor': 'two-first',
      'd-one-a': 'one-b',
      'd-none-a': null,
    });
    // Row counts before = after, and no branch was invented for the clinic without one.
    expect(await counts()).toEqual(before);
    expect((await q(`SELECT 1 FROM "Branch" WHERE "organizationId" = 'none'`)).length).toBe(0);

    // A second run changes nothing, not even updatedAt.
    const snap = async () =>
      JSON.stringify(await q(`SELECT "id","branchId","updatedAt" FROM "Floor" ORDER BY "id"`)) +
      JSON.stringify(await q(`SELECT "id","branchId","updatedAt" FROM "Doctor" ORDER BY "id"`));
    const once = await snap();
    await client.query(sql(BACKFILL));
    expect(await snap()).toBe(once);

    // An assignment made by a person (another branch) is never overwritten by a re-run.
    await q(`UPDATE "Floor" SET "branchId" = 'two-newer' WHERE "id" = 'f-two-2'`);
    await client.query(sql(BACKFILL));
    expect((await branchOf('Floor'))['f-two-2']).toBe('two-newer');
  }, 120_000);

  it('the composite foreign key refuses a branch of another organization and a branch with rows', async () => {
    await expect(
      q(`UPDATE "Floor" SET "branchId" = 'one-b' WHERE "id" = 'f-two-1'`),
    ).rejects.toThrow(/Floor_branchId_organizationId_fkey/);
    await expect(
      q(`UPDATE "Doctor" SET "branchId" = 'one-b' WHERE "id" = 'd-two-a'`),
    ).rejects.toThrow(/Doctor_branchId_organizationId_fkey/);
    // Restrict: a branch that still has floors cannot be deleted.
    await expect(q(`DELETE FROM "Branch" WHERE "id" = 'one-b'`)).rejects.toThrow(/foreign key/i);
  });
});
