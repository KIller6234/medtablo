import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import EmbeddedPostgres from 'embedded-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// R2.2 (ADR 0039): the AlertState table, on a throw-away server (the shared test DB is already at
// the latest migration). Additive: the previous migrations run first, with data, and nothing of it
// may change.
const MIGRATIONS = fileURLToPath(new URL('../apps/server/prisma/migrations/', import.meta.url));
const MIG = '20261217100000_alert_state';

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

const insert = (over: Partial<Record<string, string>> = {}) => {
  const v = {
    regionId: '22',
    status: 'R',
    startedSource: 'provider',
    ...over,
  };
  return client.query(
    `INSERT INTO "AlertState"("regionId","status","startedAt","startedSource","lastConfirmedAt","updatedAt")
     VALUES ($1,$2,now(),$3,now(),now())`,
    [v.regionId, v.status, v.startedSource],
  );
};

describe(`migration ${MIG}`, () => {
  it('is additive: one new table, every earlier row is kept', async () => {
    const all = readdirSync(MIGRATIONS)
      .filter((n) => /^\d{14}_/.test(n))
      .sort();
    expect(all).toContain(MIG);
    for (const n of all.filter((x) => x < MIG)) await client.query(sql(n));
    await q(`INSERT INTO "Organization"("id","name","updatedAt") VALUES ('o','o',now())`);
    await q(
      `INSERT INTO "AuditLog"("id","organizationId","actor","action") VALUES ('a1','o','u','x')`,
    );
    const tablesBefore = (
      await q<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`,
      )
    )
      .map((r) => r.table_name)
      .sort();

    await client.query(sql(MIG));

    const tablesAfter = (
      await q<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`,
      )
    )
      .map((r) => r.table_name)
      .sort();
    expect(tablesAfter.filter((t) => !tablesBefore.includes(t))).toEqual(['AlertState']);
    expect(tablesBefore.filter((t) => !tablesAfter.includes(t))).toEqual([]);
    expect((await q(`SELECT 1 FROM "Organization"`)).length).toBe(1);
    expect((await q(`SELECT 1 FROM "AuditLog"`)).length).toBe(1);
    expect((await q(`SELECT 1 FROM "AlertState"`)).length).toBe(0);
  }, 120_000);

  it('has the columns of the model and a region-wide primary key (no organizationId)', async () => {
    const cols = await q<{ column_name: string; is_nullable: string }>(
      `SELECT column_name, is_nullable FROM information_schema.columns
       WHERE table_name = 'AlertState' ORDER BY column_name`,
    );
    expect(cols.map((c) => c.column_name)).toEqual([
      'lastConfirmedAt',
      'regionId',
      'startedAt',
      'startedSource',
      'status',
      'updatedAt',
    ]);
    expect(cols.every((c) => c.is_nullable === 'NO')).toBe(true);
    await insert();
    await expect(insert()).rejects.toThrow(/duplicate key|AlertState_pkey/);
  });

  it('refuses a status, a source or a region id the code never writes', async () => {
    await expect(insert({ regionId: '1', status: 'N' })).rejects.toThrow(/AlertState_status_check/);
    await expect(insert({ regionId: '2', status: 'x' })).rejects.toThrow(/AlertState_status_check/);
    await expect(insert({ regionId: '3', startedSource: 'guess' })).rejects.toThrow(
      /AlertState_startedSource_check/,
    );
    await expect(insert({ regionId: 'abc' })).rejects.toThrow(/AlertState_regionId_check/);
    await expect(insert({ regionId: '1234567' })).rejects.toThrow(/AlertState_regionId_check/);
    await insert({ regionId: '47', status: 'Y', startedSource: 'detected' });
    await insert({ regionId: '48', status: 'P' });
  });

  it('has an index on lastConfirmedAt (pruning of stale rows)', async () => {
    const idx = await q<{ indexdef: string }>(
      `SELECT indexdef FROM pg_indexes WHERE indexname = 'AlertState_lastConfirmedAt_idx'`,
    );
    expect(idx[0]?.indexdef).toMatch(/\("lastConfirmedAt"\)/);
  });

  it('contains nothing destructive and touches no other table', () => {
    const text = sql(MIG).replace(/--.*$/gm, '');
    expect(text).not.toMatch(/DROP|TRUNCATE|DELETE\s+FROM|UPDATE\s+"|ALTER\s+TABLE|INSERT/i);
    expect([...text.matchAll(/CREATE\s+TABLE\s+"([^"]+)"/gi)].map((m) => m[1])).toEqual([
      'AlertState',
    ]);
  });
});
