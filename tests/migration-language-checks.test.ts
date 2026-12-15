import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import EmbeddedPostgres from 'embedded-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Own throw-away server: the shared test DB is already at the latest migration.
const MIGRATIONS = fileURLToPath(new URL('../apps/server/prisma/migrations/', import.meta.url));
const LAST = '20261202120000_language_checks';
const OLD_STRINGS = {
  uk: { schedule: 'Розклад прийому лікарів', doctor: 'Лікар', cabinet: 'Кабінет', floor: 'Пов.' },
  en: { schedule: 'Doctors’ schedule', doctor: 'Doctor', cabinet: 'Room', floor: 'Fl.' },
};

let dir = '';
let pg: EmbeddedPostgres;
let client: Awaited<ReturnType<EmbeddedPostgres['getPgClient']>>;

const apply = (name: string) =>
  client.query(readFileSync(join(MIGRATIONS, name, 'migration.sql'), 'utf8'));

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

describe(`migration ${LAST} on a database seeded before task 4.1`, () => {
  it('applies on top of the old seed rows (uk + en, builtin, enabled, old strings)', async () => {
    const all = readdirSync(MIGRATIONS)
      .filter((n) => /^\d{14}_/.test(n) && n <= LAST) // later migrations are not part of this test
      .sort();
    expect(all.at(-1)).toBe(LAST);
    for (const n of all.slice(0, -1)) await apply(n);
    await client.query(
      `INSERT INTO "Organization"("id","name","updatedAt") VALUES ('o1','Org',now())`,
    );
    for (const [code, name] of [
      ['uk', 'Українська'],
      ['en', 'English'],
    ] as const) {
      await client.query(
        `INSERT INTO "Language"("id","organizationId","code","name","builtin","enabled","strings","updatedAt")
         VALUES ($1,'o1',$2,$3,true,true,$4,now())`,
        [`l-${code}`, code, name, JSON.stringify(OLD_STRINGS[code])],
      );
    }
    await expect(apply(LAST)).resolves.toBeDefined();
    const { rows } = await client.query(
      `SELECT "code","enabled","strings" FROM "Language" ORDER BY "code"`,
    );
    expect(rows.map((r) => r.code)).toEqual(['en', 'uk']);
    expect(rows[0].strings).toEqual(OLD_STRINGS.en);
  }, 120_000);

  it('then enforces the rules: uk cannot be disabled, bad codes and foreign builtins are refused', async () => {
    const ins = (code: string, enabled: boolean, builtin: boolean) =>
      client.query(
        `INSERT INTO "Language"("id","organizationId","code","name","builtin","enabled","updatedAt")
         VALUES ($1,'o1',$2,'x',$3,$4,now())`,
        [`t-${code}-${enabled}-${builtin}`, code, builtin, enabled],
      );
    await expect(
      client.query(`UPDATE "Language" SET "enabled"=false WHERE "code"='uk'`),
    ).rejects.toThrow(/Language_uk_enabled_check/);
    await expect(ins('Deutsch', true, false)).rejects.toThrow(/Language_code_check/);
    await expect(ins('de', true, true)).rejects.toThrow(/Language_builtin_check/);
    await expect(ins('pt-BR', true, false)).resolves.toBeDefined();
    await expect(
      client.query(`UPDATE "Language" SET "enabled"=false WHERE "code"='en'`),
    ).resolves.toBeDefined();
  });
});

describe(`migration ${LAST} on a database with wrong rows`, () => {
  it('normalises uk disabled, builtin de and an upper-case code, and keeps a colliding one', async () => {
    const dir2 = mkdtempSync(join(tmpdir(), 'medtablo-mig-pg2-'));
    const pg2 = new EmbeddedPostgres({
      databaseDir: dir2,
      user: 'medtablo',
      password: 'medtablo',
      port: 40000 + Math.floor(Math.random() * 10000),
      persistent: false,
      onLog: () => {},
      onError: () => {},
    });
    await pg2.initialise();
    await pg2.start();
    await pg2.createDatabase('mig2');
    const c = pg2.getPgClient('mig2');
    await c.connect();
    try {
      const all = readdirSync(MIGRATIONS)
        .filter((n) => /^\d{14}_/.test(n) && n <= LAST)
        .sort();
      for (const n of all.slice(0, -1))
        await c.query(readFileSync(join(MIGRATIONS, n, 'migration.sql'), 'utf8'));
      await c.query(
        `INSERT INTO "Organization"("id","name","updatedAt") VALUES ('o1','Org',now())`,
      );
      const ins = (id: string, code: string, enabled: boolean, builtin: boolean) =>
        c.query(
          `INSERT INTO "Language"("id","organizationId","code","name","builtin","enabled","updatedAt")
           VALUES ($1,'o1',$2,'x',$3,$4,now())`,
          [id, code, builtin, enabled],
        );
      await ins('a', 'uk', false, true);
      await ins('b', 'de', true, true);
      await ins('c', 'PL', true, false);
      await ins('d', 'cs', true, false);
      await ins('e', 'CS', true, false); // collides with 'cs' after lower-casing: stays as it is
      await c.query(readFileSync(join(MIGRATIONS, LAST, 'migration.sql'), 'utf8'));
      const { rows } = await c.query(
        `SELECT "id","code","enabled","builtin" FROM "Language" ORDER BY "id"`,
      );
      expect(rows).toEqual([
        { id: 'a', code: 'uk', enabled: true, builtin: true },
        { id: 'b', code: 'de', enabled: true, builtin: false },
        { id: 'c', code: 'pl', enabled: true, builtin: false },
        { id: 'd', code: 'cs', enabled: true, builtin: false },
        { id: 'e', code: 'CS', enabled: true, builtin: false },
      ]);
      await expect(ins('f', 'zh-Hant-TW', true, false)).resolves.toBeDefined();
      await expect(ins('g', 'XX', true, false)).rejects.toThrow(/Language_code_check/);
      // 36 characters: the player schema caps a code at 35
      await expect(ins('h', `en${'-bbbbbbbb'.repeat(3)}-bbbbbb`, true, false)).rejects.toThrow(
        /Language_code_check/,
      );
      await expect(
        ins('i', `en${'-bbbbbbbb'.repeat(3)}-bbbbb`, true, false),
      ).resolves.toBeDefined();
    } finally {
      await c.end().catch(() => {});
      await pg2.stop().catch(() => {});
      rmSync(dir2, { recursive: true, force: true });
    }
  }, 120_000);

  it('handles several organizations: UK disabled, EN builtin, EN/En/en collisions', async () => {
    const dir3 = mkdtempSync(join(tmpdir(), 'medtablo-mig-pg3-'));
    const pg3 = new EmbeddedPostgres({
      databaseDir: dir3,
      user: 'medtablo',
      password: 'medtablo',
      port: 40000 + Math.floor(Math.random() * 10000),
      persistent: false,
      onLog: () => {},
      onError: () => {},
    });
    await pg3.initialise();
    await pg3.start();
    await pg3.createDatabase('mig3');
    const c = pg3.getPgClient('mig3');
    await c.connect();
    try {
      const all = readdirSync(MIGRATIONS)
        .filter((n) => /^\d{14}_/.test(n) && n <= LAST)
        .sort();
      for (const n of all.slice(0, -1))
        await c.query(readFileSync(join(MIGRATIONS, n, 'migration.sql'), 'utf8'));
      for (const o of ['o1', 'o2', 'o3'])
        await c.query(
          `INSERT INTO "Organization"("id","name","updatedAt") VALUES ($1,'Org',now())`,
          [o],
        );
      const ins = (id: string, org: string, code: string, enabled: boolean, builtin: boolean) =>
        c.query(
          `INSERT INTO "Language"("id","organizationId","code","name","builtin","enabled","updatedAt")
           VALUES ($1,$2,$3,'x',$4,$5,now())`,
          [id, org, code, builtin, enabled],
        );
      await ins('uk2', 'o2', 'UK', false, false); // upper-case + disabled
      await ins('en2', 'o2', 'EN', true, true); // must stay builtin after becoming "en"
      await ins('x1', 'o3', 'EN', true, false);
      await ins('x2', 'o3', 'En', true, false);
      await ins('x3', 'o3', 'en', true, false); // already plain: wins, the others stay
      await ins('y1', 'o1', 'DE', true, false);
      await ins('y2', 'o1', 'De', true, false); // no plain row: exactly one becomes "de"
      await c.query(readFileSync(join(MIGRATIONS, LAST, 'migration.sql'), 'utf8'));
      const { rows } = await c.query(
        `SELECT "id","code","enabled","builtin" FROM "Language" ORDER BY "id"`,
      );
      const by = Object.fromEntries(rows.map((r) => [r.id, r]));
      expect(by.uk2).toMatchObject({ code: 'uk', enabled: true, builtin: false });
      expect(by.en2).toMatchObject({ code: 'en', enabled: true, builtin: true });
      expect(by.x3.code).toBe('en');
      expect([by.x1.code, by.x2.code]).toEqual(['EN', 'En']);
      expect(rows.filter((r) => ['y1', 'y2'].includes(r.id) && r.code === 'de')).toHaveLength(1);
    } finally {
      await c.end().catch(() => {});
      await pg3.stop().catch(() => {});
      rmSync(dir3, { recursive: true, force: true });
    }
  }, 120_000);
});
