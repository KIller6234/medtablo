// СА-10, P6.3, P6.4 (ADR 0050): the partner tables on a throw-away server. Additive; earlier migrations
// first, with a staff user and a client already in place.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import EmbeddedPostgres from 'embedded-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const MIGRATIONS = fileURLToPath(new URL('../apps/server/prisma/migrations/', import.meta.url));
const MIG = '20261229100000_partners';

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

const partner = (id: string, column?: string, value?: number | string) =>
  client.query(
    column
      ? `INSERT INTO "Partner"("id","name","createdBy","updatedAt","${column}") VALUES ($1,$2,'t',now(),$3)`
      : `INSERT INTO "Partner"("id","name","createdBy","updatedAt") VALUES ($1,$2,'t',now())`,
    column ? [id, `name ${id}`, value] : [id, `name ${id}`],
  );

const accrual = (over: Record<string, string | number>) => {
  const row: Record<string, string | number> = {
    id: 'a1',
    partnerId: 'p1',
    organizationId: 'o',
    baseKop: 100,
    rateKind: 'commission',
    rateBp: 1000,
    amountKop: 10,
    status: 'accrued',
    reason: 'sale',
    ...over,
  };
  const keys = Object.keys(row);
  const cast = (k: string, i: number) =>
    k === 'status'
      ? `$${i + 1}::"PartnerAccrualStatus"`
      : k === 'rateKind'
        ? `$${i + 1}::"PartnerRateKind"`
        : `$${i + 1}`;
  return client.query(
    `INSERT INTO "PartnerAccrual"(${keys.map((k) => `"${k}"`).join(',')},"accruedOn","createdBy","updatedAt")
     VALUES (${keys.map(cast).join(',')},'2026-12-01','t',now())`,
    keys.map((k) => row[k]),
  );
};

describe(`migration ${MIG}`, () => {
  it('is additive: two new tables, every earlier row is kept', async () => {
    const all = readdirSync(MIGRATIONS)
      .filter((n) => /^\d{14}_/.test(n))
      .sort();
    expect(all).toContain(MIG);
    for (const n of all.filter((x) => x < MIG)) await client.query(sql(n));
    await q(`INSERT INTO "Organization"("id","name","updatedAt") VALUES ('o','o',now())`);
    await q(
      `INSERT INTO "PlatformUser"("id","email","passwordHash","role","totpSecretEnc","updatedAt")
       VALUES ('u','u@x.org','h','manager','t',now())`,
    );
    const names = async () =>
      (
        await q<{ table_name: string }>(
          `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`,
        )
      )
        .map((r) => r.table_name)
        .sort();
    const before = await names();
    await client.query(sql(MIG));
    const after = await names();
    expect(after.filter((t) => !before.includes(t))).toEqual(['Partner', 'PartnerAccrual']);
    expect(before.filter((t) => !after.includes(t))).toEqual([]);
    expect(await q(`SELECT "partnerId" FROM "Organization"`)).toEqual([{ partnerId: null }]);
    expect(await q(`SELECT "partnerId" FROM "PlatformUser"`)).toEqual([{ partnerId: null }]);
  }, 120_000);

  it('a new partner has a zero quota and a zero rate', async () => {
    await partner('p1');
    expect(
      await q(`SELECT "maxClients","maxAccesses","rateBp","status" FROM "Partner" WHERE id='p1'`),
    ).toEqual([{ maxClients: 0, maxAccesses: 0, rateBp: 0, status: 'active' }]);
  });

  it('refuses a rate over 100 %, a negative quota, a duplicate name in another case, a half-suspended row', async () => {
    await expect(partner('p2', 'rateBp', 10_001)).rejects.toThrow(/rateBp_check/);
    await expect(partner('p3', 'maxClients', -1)).rejects.toThrow(/quota_check/);
    await client.query(
      `INSERT INTO "Partner"("id","name","createdBy","updatedAt") VALUES ('p4','Same Name','t',now())`,
    );
    await expect(
      client.query(
        `INSERT INTO "Partner"("id","name","createdBy","updatedAt") VALUES ('p5','SAME name','t',now())`,
      ),
    ).rejects.toThrow(/name_lower_key/);
    await expect(
      client.query(`UPDATE "Partner" SET "status"='suspended' WHERE id='p1'`),
    ).rejects.toThrow(/suspended_check/);
  });

  it('ties the partner role to a partner and nobody else', async () => {
    const make = (id: string, role: string, partnerId: string | null) =>
      client.query(
        `INSERT INTO "PlatformUser"("id","email","passwordHash","role","totpSecretEnc","partnerId","updatedAt")
         VALUES ($1,$1||'@x.org','h',$2::"PlatformRole",'t',$3,now())`,
        [id, role, partnerId],
      );
    await make('pu1', 'partner', 'p1');
    await expect(make('pu2', 'partner', null)).rejects.toThrow(/partner_role_check/);
    await expect(make('pu3', 'manager', 'p1')).rejects.toThrow(/partner_role_check/);
    await expect(make('pu4', 'partner', 'no-such')).rejects.toThrow(/partnerId_fkey/);
  });

  it('recomputes the amount: exact, half up; wrong sums and bad states are refused', async () => {
    await accrual({ id: 'ok1', baseKop: 100, rateBp: 1000, amountKop: 10 });
    await accrual({ id: 'ok2', baseKop: 1, rateBp: 5000, amountKop: 1 });
    await accrual({ id: 'ok3', baseKop: 1, rateBp: 4999, amountKop: 0 });
    await accrual({ id: 'ok4', baseKop: 2_000_000_000, rateBp: 10_000, amountKop: 2_000_000_000 });
    await expect(accrual({ id: 'b1', amountKop: 11 })).rejects.toThrow(/amount_check/);
    await expect(accrual({ id: 'b2', baseKop: 0, amountKop: 0 })).rejects.toThrow(/base_check/);
    await expect(accrual({ id: 'b3', baseKop: 2_000_000_001 })).rejects.toThrow();
    await expect(accrual({ id: 'b4', rateBp: 10_001, amountKop: 100 })).rejects.toThrow(
      /rate_check/,
    );
    await expect(accrual({ id: 'b5', status: 'paid' })).rejects.toThrow(/state_check/);
    await expect(accrual({ id: 'b6', reason: '   ' })).rejects.toThrow(/reason_check/);
    await expect(accrual({ id: 'b7', currency: 'USD' })).rejects.toThrow(/currency_check/);
    await expect(accrual({ id: 'b8', source: 'guess' })).rejects.toThrow(/source_check/);
  });

  it('keeps a partner with logins, clients or accruals from being removed', async () => {
    await expect(client.query(`DELETE FROM "Partner" WHERE id='p1'`)).rejects.toThrow(
      /foreign key|fkey/i,
    );
    await q(`UPDATE "Organization" SET "partnerId"='p1' WHERE id='o'`);
    await expect(client.query(`DELETE FROM "Partner" WHERE id='p4'`)).resolves.toBeDefined();
  });

  it('contains nothing destructive and alters only what it should', () => {
    const text = sql(MIG).replace(/--.*$/gm, '');
    expect(text).not.toMatch(/DROP|TRUNCATE|DELETE\s+FROM|UPDATE\s+"|INSERT/i);
    expect([...text.matchAll(/ALTER\s+TABLE\s+"([^"]+)"/gi)].map((m) => m[1])).toEqual(
      expect.arrayContaining(['Organization', 'PlatformUser', 'Partner', 'PartnerAccrual']),
    );
  });
});
