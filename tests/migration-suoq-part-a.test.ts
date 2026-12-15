import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import EmbeddedPostgres from 'embedded-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Own throw-away server: the shared test DB is already at the latest migration.
const MIGRATIONS = fileURLToPath(new URL('../apps/server/prisma/migrations/', import.meta.url));
// Two files: Postgres cannot use a new enum value in the transaction that added it.
const TARGETS = ['20261208130000_role_owner', '20261208130100_platform_suoq_part_a'];

// Starting and stopping an own Postgres is slow on a loaded machine (the default hook limit is 10 s).
const HOOK_TIMEOUT = 180_000;

let dir = '';
let pg: EmbeddedPostgres;
let client: Awaited<ReturnType<EmbeddedPostgres['getPgClient']>>;

const apply = (name: string) =>
  client.query(readFileSync(join(MIGRATIONS, name, 'migration.sql'), 'utf8'));

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'medtablo-mig-suoq-'));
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
}, HOOK_TIMEOUT);
afterAll(async () => {
  await client?.end().catch(() => {});
  await pg?.stop().catch(() => {});
  if (dir) rmSync(dir, { recursive: true, force: true });
}, HOOK_TIMEOUT);

describe('migrations of part А on a database with data', () => {
  it('keeps every row, gives each organization its own uuid and appoints nobody', async () => {
    const all = readdirSync(MIGRATIONS)
      .filter((n) => /^\d{14}_/.test(n) && n <= TARGETS[1]!)
      .sort();
    expect(all.slice(-2)).toEqual(TARGETS);
    for (const n of all.slice(0, -2)) await apply(n);
    await client.query(`
      INSERT INTO "Organization"("id","name","updatedAt")
        VALUES ('o1','Org',now()), ('o2','Org 2',now());
      INSERT INTO "User"("id","organizationId","login","passwordHash","role","updatedAt")
        VALUES ('u1','o1','admin','x','admin',now());
      INSERT INTO "Session"("id","organizationId","userId","tokenHash","expiresAt","updatedAt")
        VALUES ('s1','o1','u1','h',now(),now());
      INSERT INTO "Screen"("id","organizationId","name","updatedAt")
        VALUES ('sc1','o1','Hall',now());
      INSERT INTO "Entitlement"("id","organizationId","productCode","limits","startsAt","endsAt",
          "status","createdBy","updatedAt")
        VALUES ('e1','o1','medical','{"screens":1,"branches":1,"users":1}','2026-01-01',
          '2027-01-01','active','test',now());
      INSERT INTO "AuditLog"("id","organizationId","actor","action")
        VALUES ('a1','o1','admin','update');
    `);

    for (const target of TARGETS) await apply(target);

    const query = async (sql: string) => (await client.query(sql)).rows;
    const orgs = await query(
      `SELECT "uuid"::text, "slug", "maxScreens" FROM "Organization" ORDER BY "id"`,
    );
    expect(new Set(orgs.map((o) => o.uuid)).size).toBe(2);
    expect(orgs.every((o) => o.slug === null && o.maxScreens === null)).toBe(true);
    expect(await query(`SELECT "role"::text FROM "User"`)).toEqual([{ role: 'admin' }]);
    expect(await query(`SELECT "impersonatedBy" FROM "Session"`)).toEqual([
      { impersonatedBy: null },
    ]);
    expect(await query(`SELECT "branchId" FROM "Screen"`)).toEqual([{ branchId: null }]);
    expect(await query(`SELECT "kind"::text, "branchIds" FROM "Entitlement"`)).toEqual([
      { kind: 'subscription', branchIds: [] },
    ]);
    expect(await query(`SELECT "impersonatedBy" FROM "AuditLog"`)).toEqual([
      { impersonatedBy: null },
    ]);
    // A row inserted by anything that does not know the column still gets an address.
    await client.query(
      `INSERT INTO "Organization"("id","name","updatedAt") VALUES ('o3','Org 3',now())`,
    );
    expect(await query(`SELECT "uuid" FROM "Organization" WHERE "uuid" IS NULL`)).toEqual([]);
  }, 120_000);
}, 60_000);
