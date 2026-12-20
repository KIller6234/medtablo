// Д5 (ADR 0040): the WidgetKey table, on a throw-away server. Additive; earlier migrations first.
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
const MIG = '20261219100000_widget_key';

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

const KEY = `wk_${'a'.repeat(22)}`;
const insert = (
  id: string,
  over: { publicKey?: string; label?: string; origins?: string[] } = {},
) =>
  client.query(
    `INSERT INTO "WidgetKey"("id","organizationId","publicKey","label","allowedOrigins","consentAt","consentBy","updatedAt")
     VALUES ($1,'o',$2,$3,$4,now(),'u',now())`,
    [id, over.publicKey ?? KEY, over.label ?? '', over.origins ?? []],
  );
const tables = async () =>
  (
    await q<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`,
    )
  )
    .map((r) => r.table_name)
    .sort();

describe(`migration ${MIG}`, () => {
  it('is additive: one new table, every earlier row is kept', async () => {
    const all = readdirSync(MIGRATIONS)
      .filter((n) => /^\d{14}_/.test(n))
      .sort();
    expect(all).toContain(MIG);
    for (const n of all.filter((x) => x < MIG)) await client.query(sql(n));
    await q(`INSERT INTO "Organization"("id","name","updatedAt") VALUES ('o','o',now())`);
    const before = await tables();
    await client.query(sql(MIG));
    const after = await tables();
    expect(after.filter((t) => !before.includes(t))).toEqual(['WidgetKey']);
    expect(before.filter((t) => !after.includes(t))).toEqual([]);
    expect((await q(`SELECT 1 FROM "Organization"`)).length).toBe(1);
  }, 120_000);

  it('CHECKs the key format, the label and the number of sites; the key is unique', async () => {
    await insert('1', { origins: ['https://a.com'] });
    await expect(insert('2')).rejects.toThrow(/WidgetKey_publicKey_key/);
    await expect(insert('3', { publicKey: 'wk_short' })).rejects.toThrow(/publicKey_check/);
    const other = `wk_${'b'.repeat(22)}`;
    await expect(insert('4', { publicKey: other, label: 'x'.repeat(81) })).rejects.toThrow(
      /label_check/,
    );
    const many = Array.from({ length: 11 }, (_, i) => `https://h${i}.com`);
    await expect(insert('5', { publicKey: other, origins: many })).rejects.toThrow(
      /allowedOrigins_check/,
    );
  });

  it('a removed organization takes its keys with it', async () => {
    await q(`DELETE FROM "Organization" WHERE "id" = 'o'`);
    expect(await q(`SELECT 1 FROM "WidgetKey"`)).toEqual([]);
  });

  it('contains nothing destructive and alters no other table', () => {
    const text = sql(MIG).replace(/--.*$/gm, '');
    expect(text).not.toMatch(/DROP|TRUNCATE|DELETE\s+FROM|UPDATE\s+"|INSERT/i);
    expect([...text.matchAll(/ALTER\s+TABLE\s+"([^"]+)"/gi)].map((m) => m[1])).toEqual([
      'WidgetKey',
    ]);
  });
});
