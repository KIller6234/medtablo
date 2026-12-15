import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import EmbeddedPostgres from 'embedded-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Own throw-away server: the shared test DB is already at the latest migration.
const MIGRATIONS = fileURLToPath(new URL('../apps/server/prisma/migrations/', import.meta.url));
const TARGET = '20261208120000_platform_data_model';

let dir = '';
let pg: EmbeddedPostgres;
let client: Awaited<ReturnType<EmbeddedPostgres['getPgClient']>>;

const apply = (name: string) =>
  client.query(readFileSync(join(MIGRATIONS, name, 'migration.sql'), 'utf8'));

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'medtablo-mig-platform-'));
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

describe(`migration ${TARGET} on a database with МедТабло data`, () => {
  it('keeps the rows, classifies the journal and inserts the products', async () => {
    const all = readdirSync(MIGRATIONS)
      .filter((n) => /^\d{14}_/.test(n) && n <= TARGET)
      .sort();
    expect(all.at(-1)).toBe(TARGET);
    for (const n of all.slice(0, -1)) await apply(n);
    await client.query(
      `INSERT INTO "Organization"("id","name","updatedAt") VALUES ('o1','Org',now())`,
    );
    const row = (id: string, actor: string, userId: string | null, entity: string, action = 'x') =>
      client.query(
        `INSERT INTO "AuditLog"("id","organizationId","actor","userId","action","entity")
         VALUES ($1,'o1',$2,$3,$4,$5)`,
        [id, actor, userId, action, entity],
      );
    await row('r1', 'admin', 'u1', 'doctors');
    await row('r2', 'system', null, 'alert');
    await row('r3', 'server-cli', null, 'user', 'password_reset');
    await row('r4', 'system', null, 'session'); // a mistyped login "system" is not the system
    await row('r5', 'system', 'u9', 'doctors'); // a user whose login is "system"
    await row('r6', 'server-cli', null, 'session', 'login_failed');

    await apply(TARGET);

    const journal = await client.query(
      `SELECT "id","actorType","organizationId" FROM "AuditLog" ORDER BY "id"`,
    );
    expect(journal.rows.map((r) => [r.id, r.actorType, r.organizationId])).toEqual([
      ['r1', 'client', 'o1'],
      ['r2', 'system', 'o1'],
      ['r3', 'system', 'o1'],
      ['r4', 'client', 'o1'],
      ['r5', 'client', 'o1'],
      ['r6', 'client', 'o1'],
    ]);
    const org = await client.query(`SELECT "name","edrpou","contacts" FROM "Organization"`);
    expect(org.rows).toEqual([{ name: 'Org', edrpou: null, contacts: {} }]);
    const products = await client.query(`SELECT "code","status" FROM "Product" ORDER BY "code"`);
    expect(products.rows).toHaveLength(5);
    expect(products.rows.filter((p) => p.status === 'on_sale').map((p) => p.code)).toEqual([
      'medical',
    ]);
    // Nobody loses or gains access by migrating: no entitlement is created for existing clients.
    expect((await client.query(`SELECT count(*)::int AS n FROM "Entitlement"`)).rows[0].n).toBe(0);
  }, 120_000);

  it('lets TRUNCATE through while the journal holds no platform row', async () => {
    await client.query('BEGIN');
    await expect(client.query(`TRUNCATE "AuditLog"`)).resolves.toBeDefined();
    await client.query('ROLLBACK');
  });
});
