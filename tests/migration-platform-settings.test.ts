// СА-12 (ADR 0048): the PlatformSetting table, on a throw-away server. Additive; earlier migrations first.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import EmbeddedPostgres from 'embedded-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const MIGRATIONS = fileURLToPath(new URL('../apps/server/prisma/migrations/', import.meta.url));
const MIG = '20261227100000_platform_settings';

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

const SEALED = `s1.${'0123abcd'}.${'A'.repeat(16)}.${'B'.repeat(40)}`;
const put = (key: string, value: string, secret: boolean) =>
  client.query(
    `INSERT INTO "PlatformSetting"("key","value","secret","updatedBy","updatedAt") VALUES ($1,$2,$3,'o@x.org',now())`,
    [key, value, secret],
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
    expect(after.filter((t) => !before.includes(t))).toEqual(['PlatformSetting']);
    expect(before.filter((t) => !after.includes(t))).toEqual([]);
    expect((await q(`SELECT 1 FROM "Organization"`)).length).toBe(1);
  }, 120_000);

  it('accepts an open setting and a sealed secret', async () => {
    await put('seller.name', 'ТОВ «Приклад»', false);
    await put('mail.password', SEALED, true);
    expect(await q(`SELECT 1 FROM "PlatformSetting"`)).toHaveLength(2);
  });

  it('refuses a secret that is not sealed, an empty or a huge open value, and a bad key', async () => {
    await expect(put('payment.apiKey', 'plain-text-key', true)).rejects.toThrow(/value_check/);
    await expect(
      put('alerts.token', `s1.${'0123abcd'}.short.${'B'.repeat(40)}`, true),
    ).rejects.toThrow(/value_check/);
    await expect(put('seller.address', '', false)).rejects.toThrow(/value_check/);
    await expect(put('seller.address', 'x'.repeat(1025), false)).rejects.toThrow(/value_check/);
    await expect(put('Bad Key', 'x', false)).rejects.toThrow(/key_check/);
    await expect(put('nodot', 'x', false)).rejects.toThrow(/key_check/);
  });

  it('keeps the key unique', async () => {
    await expect(put('seller.name', 'other', false)).rejects.toThrow(/pkey/);
  });

  it('contains nothing destructive and alters no other table', () => {
    const text = sql(MIG).replace(/--.*$/gm, '');
    expect(text).not.toMatch(/DROP|TRUNCATE|DELETE\s+FROM|UPDATE\s+"|INSERT/i);
    expect([...text.matchAll(/ALTER\s+TABLE\s+"([^"]+)"/gi)].map((m) => m[1])).toEqual([
      'PlatformSetting',
      'PlatformSetting',
    ]);
  });
});
