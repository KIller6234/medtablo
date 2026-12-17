import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import EmbeddedPostgres from 'embedded-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Perf review S1/S5: partial index on AuditLog.impersonatedBy, Screen.lastSeenAt index dropped, on a
// throw-away server (the shared test DB is already at the latest migration).
const MIGRATIONS = fileURLToPath(new URL('../apps/server/prisma/migrations/', import.meta.url));
const MIG = '20261215150000_auditlog_impersonated_index';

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

const indexDef = async (name: string) =>
  (await q<{ indexdef: string }>(`SELECT indexdef FROM pg_indexes WHERE indexname = $1`, [name]))[0]
    ?.indexdef;

describe(`migration ${MIG}`, () => {
  it('is additive: creates a partial index, drops the lastSeenAt one, keeps every row', async () => {
    const all = readdirSync(MIGRATIONS)
      .filter((n) => /^\d{14}_/.test(n))
      .sort();
    expect(all).toContain(MIG);
    for (const n of all.filter((x) => x < MIG)) await client.query(sql(n));
    await q(`INSERT INTO "Organization"("id","name","updatedAt") VALUES ('o','o',now())`);
    await q(
      `INSERT INTO "Screen"("id","organizationId","name","lastSeenAt","updatedAt") VALUES ('s','o','s',now(),now())`,
    );
    await q(
      `INSERT INTO "AuditLog"("id","organizationId","actor","action") VALUES ('a1','o','u','x')`,
    );
    expect(await indexDef('Screen_lastSeenAt_idx')).toBeDefined();
    expect(await indexDef('AuditLog_impersonatedBy_createdAt_idx')).toBeUndefined();

    await client.query(sql(MIG));

    const def = await indexDef('AuditLog_impersonatedBy_createdAt_idx');
    expect(def).toMatch(/\("impersonatedBy", "createdAt"\)/);
    expect(def).toMatch(/WHERE \(?"impersonatedBy" IS NOT NULL\)?/);
    expect(await indexDef('Screen_lastSeenAt_idx')).toBeUndefined();
    expect((await q(`SELECT 1 FROM "AuditLog"`)).length).toBe(1);
    expect((await q(`SELECT 1 FROM "Screen"`)).length).toBe(1);
  }, 120_000);

  it('can be run again without error and without changing anything', async () => {
    await client.query(sql(MIG));
    expect(await indexDef('AuditLog_impersonatedBy_createdAt_idx')).toBeDefined();
    expect(await indexDef('Screen_lastSeenAt_idx')).toBeUndefined();
  });

  it('contains no destructive statement other than dropping that one index', () => {
    const text = sql(MIG).replace(/--.*$/gm, '');
    expect(text).not.toMatch(/DROP\s+(TABLE|COLUMN|TYPE)|TRUNCATE|DELETE\s+FROM|UPDATE\s+"/i);
    expect([...text.matchAll(/DROP\s+INDEX[^;]*/gi)].map((m) => m[0])).toEqual([
      'DROP INDEX IF EXISTS "Screen_lastSeenAt_idx"',
    ]);
  });
});
