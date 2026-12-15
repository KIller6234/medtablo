import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import EmbeddedPostgres from 'embedded-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Own throw-away server: the shared test DB is already at the latest migration.
const MIGRATIONS = fileURLToPath(new URL('../apps/server/prisma/migrations/', import.meta.url));
const NAME = '20261206130000_alerts_provider_ukrainealarm';

let dir = '';
let pg: EmbeddedPostgres;
let client: Awaited<ReturnType<EmbeddedPostgres['getPgClient']>>;

const sql = (name: string) => readFileSync(join(MIGRATIONS, name, 'migration.sql'), 'utf8');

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

const alertsOf = async (org: string) =>
  (await client.query(`SELECT "alerts" FROM "Settings" WHERE "organizationId" = $1`, [org])).rows[0]
    .alerts;

describe(`migration ${NAME}`, () => {
  it('removes hromadaUid and uidChanges and nothing else, only from objects, and is idempotent', async () => {
    const all = readdirSync(MIGRATIONS)
      .filter((n) => /^\d{14}_/.test(n))
      .sort();
    expect(all).toContain(NAME);
    for (const n of all.filter((x) => x < NAME)) await client.query(sql(n));

    const rows: [string, unknown][] = [
      [
        'legacy',
        {
          oblast: 21,
          hromadaUid: '564',
          uidChanges: [1, 2],
          partialAsYellow: false,
          siren: true,
          showMap: false,
        },
      ],
      ['only-uid', { oblast: 3, hromadaUid: '' }],
      ['clean', { oblast: 10, regionId: '124', partialAsYellow: true, siren: false }],
      ['empty', {}],
      ['array', ['hromadaUid', 'uidChanges', 'x']],
      ['string', 'hromadaUid'],
      ['null-json', null],
    ];
    for (const [id, alerts] of rows) {
      await client.query(
        `INSERT INTO "Organization"("id","name","updatedAt") VALUES ($1,$1,now())`,
        [id],
      );
      await client.query(
        `INSERT INTO "Settings"("id","organizationId","langRotation","alerts","queue","updatedAt")
         VALUES ($1,$1,'{}'::jsonb,$2::jsonb,'{}'::jsonb,now())`,
        [id, JSON.stringify(alerts)],
      );
    }

    await client.query(sql(NAME));
    expect(await alertsOf('legacy')).toEqual({
      oblast: 21,
      partialAsYellow: false,
      siren: true,
      showMap: false,
    });
    expect(await alertsOf('only-uid')).toEqual({ oblast: 3 });
    expect(await alertsOf('clean')).toEqual({
      oblast: 10,
      regionId: '124',
      partialAsYellow: true,
      siren: false,
    });
    expect(await alertsOf('empty')).toEqual({});
    // not objects: untouched (a JSON array would lose the matching elements otherwise)
    expect(await alertsOf('array')).toEqual(['hromadaUid', 'uidChanges', 'x']);
    expect(await alertsOf('string')).toBe('hromadaUid');
    expect(await alertsOf('null-json')).toBeNull();

    const before = (await client.query(`SELECT "id","alerts" FROM "Settings" ORDER BY "id"`)).rows;
    await client.query(sql(NAME)); // a second run
    const after = (await client.query(`SELECT "id","alerts" FROM "Settings" ORDER BY "id"`)).rows;
    expect(after).toEqual(before);
    // no audit row is written
    expect((await client.query(`SELECT count(*)::int AS n FROM "AuditLog"`)).rows[0].n).toBe(0);
  }, 120_000);
});
