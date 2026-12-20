import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createPrisma } from './db.js';
import { deleteLanguage } from './languages/service.js';
import { Prisma } from './generated/prisma/client.js';
import {
  forOrganization,
  NOOP_HOOKS,
  REALTIME_IGNORED_MODELS,
  REALTIME_MODELS,
  type WriteHooks,
} from './tenant.js';

// ADR 0012 decision 5: the single write hook of the tenant extension.
const db = createPrisma();
let org = '';
let other = '';
const onWrite = vi.fn<WriteHooks['onWrite']>();
const scoped = () => forOrganization(db, org, { onWrite });
const hours = ['', '', '', '', ''];

beforeAll(async () => {
  org = (await db.organization.create({ data: { name: 'hooks A' } })).id;
  other = (await db.organization.create({ data: { name: 'hooks B' } })).id;
});
afterAll(async () => {
  const where = { organizationId: { in: [org, other] } };
  await db.auditLog.deleteMany({ where });
  await db.session.deleteMany({ where });
  await db.user.deleteMany({ where });
  await db.screen.deleteMany({ where });
  await db.doctor.deleteMany({ where });
  await db.language.deleteMany({ where });
  await db.settings.deleteMany({ where });
  await db.floor.deleteMany({ where });
  await db.organization.deleteMany({ where: { id: { in: [org, other] } } });
  await db.$disconnect();
});

/** Runs `fn` against the scoped client and returns how many times the hook fired. */
async function fires(fn: (s: ReturnType<typeof scoped>) => Promise<unknown>): Promise<number> {
  onWrite.mockClear();
  await fn(scoped());
  return onWrite.mock.calls.length;
}

describe('model classification', () => {
  const all = Object.values(Prisma.ModelName);

  it('every model of the schema is in exactly one of the notifying / ignored lists', () => {
    const unclassified = all.filter(
      (m) => !REALTIME_MODELS.has(m) && !REALTIME_IGNORED_MODELS.has(m),
    );
    expect(
      unclassified,
      'new model: decide whether a write to it changes what the boards show',
    ).toEqual([]);
    for (const m of all)
      expect(REALTIME_MODELS.has(m) && REALTIME_IGNORED_MODELS.has(m)).toBe(false);
  });

  it('the lists name no model that does not exist', () => {
    for (const m of [...REALTIME_MODELS, ...REALTIME_IGNORED_MODELS]) expect(all).toContain(m);
  });

  it('raw SQL ($executeRaw / $queryRaw) exists only in the one reviewed place (they bypass the extension)', () => {
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) {
          if (name !== 'generated') walk(p);
        } else if (p.endsWith('.ts') && !p.endsWith('.test.ts')) {
          if (/\$(execute|query)Raw(Unsafe)?\s*[`(]/.test(readFileSync(p, 'utf8'))) hits.push(p);
        }
      }
    };
    walk(join(import.meta.dirname));
    // app.ts: the health probe (`select 1`); languages/service.ts: the reviewed raw UPDATEs;
    // platform/clients/bulk-extend.ts: one parameterised `SELECT … FOR UPDATE` on the client's own
    // Organization row (platform code, not tenant data) so equal bulk requests queue up;
    // migrate-existing-org-core.ts: the one-off operator CLI (R2.4), audited: parameterised UPDATEs
    // scoped by `organizationId … AND branchId IS NULL`, table names for the fingerprint from a constant.
    // platform/clients/delete.ts: FOR UPDATE of the client's own row and one UPDATE of its screens
    // that returns the old token hashes, both parameterised by the id. The matching FOR SHARE is
    // lockLiveClient (context.ts).
    // platform/team/service.ts: one constant advisory lock (СА-11), it reads and writes no table.
    expect(hits.map((p) => p.slice(import.meta.dirname.length + 1)).sort()).toEqual([
      'app.ts',
      join('languages', 'service.ts'),
      'migrate-existing-org-core.ts',
      join('platform', 'clients', 'bulk-extend.ts'),
      join('platform', 'clients', 'delete.ts'),
      join('platform', 'team', 'service.ts'),
    ]);
  });
});

describe('onWrite hook', () => {
  it('fires once for each write operation on a notifying model', async () => {
    const floor = await fires((s) => s.floor.create({ data: { organizationId: '', number: 1 } }));
    expect(floor).toBe(1);
    const f = await db.floor.findFirstOrThrow({ where: { organizationId: org, number: 1 } });
    expect(await fires((s) => s.floor.update({ where: { id: f.id }, data: { name: 'x' } }))).toBe(
      1,
    );
    expect(await fires((s) => s.floor.updateMany({ where: {}, data: { name: 'y' } }))).toBe(1);
    expect(
      await fires((s) =>
        s.doctor.createMany({
          data: [
            { organizationId: '', floorId: f.id, spec: 's', name: 'a', hours },
            { organizationId: '', floorId: f.id, spec: 's', name: 'b', hours },
          ],
        }),
      ),
    ).toBe(1);
    expect(
      await fires((s) =>
        s.language.upsert({
          where: { organizationId_code: { organizationId: org, code: 'de' } },
          create: { organizationId: '', code: 'de', name: 'Deutsch' },
          update: {},
        }),
      ),
    ).toBe(1);
    expect(
      await fires((s) =>
        s.settings.create({
          data: { organizationId: '', langRotation: {}, alerts: {}, queue: {} },
        }),
      ),
    ).toBe(1);
    expect(
      await fires((s) => s.organization.updateMany({ where: {}, data: { subtitle: 'z' } })),
    ).toBe(1);
    expect(await fires((s) => s.doctor.deleteMany({ where: {} }))).toBe(1);
    expect(
      await fires((s) =>
        s.language.delete({ where: { organizationId_code: { organizationId: org, code: 'de' } } }),
      ),
    ).toBe(1);
    expect(await fires((s) => s.settings.deleteMany({ where: {} }))).toBe(1);
    expect(await fires((s) => s.floor.deleteMany({ where: {} }))).toBe(1);
    // The hook gets the organization of the scoped client, always.
    expect(new Set(onWrite.mock.calls.map((c) => c[0]))).toEqual(new Set([org]));
  });

  it('fires for a Screen write unless it only touches liveness fields', async () => {
    const s0 = await db.screen.create({ data: { organizationId: org, name: 'tv' } });
    expect(await fires((s) => s.screen.create({ data: { organizationId: '', name: 'tv2' } }))).toBe(
      1,
    );
    expect(
      await fires((s) => s.screen.update({ where: { id: s0.id }, data: { name: 'tv1' } })),
    ).toBe(1);
    expect(
      await fires((s) =>
        s.screen.updateMany({ where: { id: s0.id }, data: { name: 'n', lastSeenAt: new Date() } }),
      ),
    ).toBe(1);
    expect(
      await fires((s) =>
        s.screen.updateMany({ where: { id: s0.id }, data: { lastSeenAt: new Date() } }),
      ),
    ).toBe(0);
    expect(
      await fires((s) =>
        s.screen.update({ where: { id: s0.id }, data: { lastSeenAt: new Date() } }),
      ),
    ).toBe(0);
    expect(await fires((s) => s.screen.deleteMany({ where: {} }))).toBe(1);
  });

  it('never fires for reads, nor for User, Session or AuditLog writes', async () => {
    expect(
      await fires(async (s) => {
        await s.floor.findMany();
        await s.doctor.count();
        await s.screen.findFirst();
        await s.organization.findFirst();
        await s.auditLog.create({ data: { organizationId: '', actor: 'a', action: 'x' } });
        const u = await s.user.create({
          data: { organizationId: '', login: `hooks-${org}`, passwordHash: 'x' },
        });
        await s.session.create({
          data: { organizationId: '', userId: u.id, tokenHash: `h-${org}`, expiresAt: new Date() },
        });
        await s.user.update({ where: { id: u.id }, data: { failedAttempts: 1 } });
        await s.session.deleteMany({ where: {} });
      }),
    ).toBe(0);
  });

  it('does not fire when the write fails', async () => {
    expect(await fires((s) => s.floor.create({ data: { organizationId: '', number: 5 } }))).toBe(1);
    await expect(
      fires((s) => s.floor.create({ data: { organizationId: '', number: 5 } })), // unique violation
    ).rejects.toThrow();
    expect(onWrite).toHaveBeenCalledTimes(0);
    await db.floor.deleteMany({ where: { organizationId: org } });
  });

  it('fires for writes inside an interactive transaction (also one that rolls back)', async () => {
    onWrite.mockClear();
    await scoped().$transaction(async (tx) => {
      await tx.floor.create({ data: { organizationId: '', number: 9 } });
    });
    expect(onWrite).toHaveBeenCalledTimes(1);
    onWrite.mockClear();
    await expect(
      scoped().$transaction(async (tx) => {
        await tx.floor.updateMany({ where: {}, data: { name: 'rolled back' } });
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');
    expect(onWrite).toHaveBeenCalledTimes(1); // over-notification is by design
    expect((await db.floor.findFirstOrThrow({ where: { organizationId: org } })).name).not.toBe(
      'rolled back',
    );
    await db.floor.deleteMany({ where: { organizationId: org } });
  });

  it('a nested write is refused, so it neither writes nor notifies', async () => {
    const f = await db.floor.create({ data: { organizationId: org, number: 31 } });
    await expect(
      fires((s) =>
        s.floor.update({
          where: { id: f.id },
          data: { doctors: { create: { organizationId: org, spec: 's', name: 'nested', hours } } },
        }),
      ),
    ).rejects.toThrow(/not allowed/);
    expect(onWrite).not.toHaveBeenCalled();
    expect(await db.doctor.count({ where: { organizationId: org, name: 'nested' } })).toBe(0);
    await db.floor.deleteMany({ where: { organizationId: org } });
  });

  it('the batch $transaction([...]) form fires once per write operation, not for reads', async () => {
    const n = await fires(async (s) => {
      await s.$transaction([
        s.floor.create({ data: { organizationId: '', number: 41 } }),
        s.floor.findMany(),
        s.floor.updateMany({ where: {}, data: { name: 'batch' } }),
        s.auditLog.create({ data: { organizationId: '', actor: 'a', action: 'x' } }),
      ]);
    });
    expect(n).toBe(2);
    await db.floor.deleteMany({ where: { organizationId: org } });
  });

  it('$markWritten() reports a raw SQL write of the same organization', async () => {
    expect(await fires(async (s) => s.$markWritten())).toBe(1);
    expect(onWrite).toHaveBeenCalledWith(org);
  });

  it('NOOP_HOOKS and the other organization never see this one', async () => {
    onWrite.mockClear();
    await forOrganization(db, other, NOOP_HOOKS).floor.create({
      data: { organizationId: '', number: 1 },
    });
    expect(onWrite).not.toHaveBeenCalled();
  });
});

describe('raw SQL path of deleteLanguage', () => {
  const addDe = async () => {
    await db.language.create({ data: { organizationId: org, code: 'de', name: 'Deutsch' } });
  };
  afterAll(async () => {
    await db.doctor.deleteMany({ where: { organizationId: org } });
    await db.language.deleteMany({ where: { organizationId: org } });
    await db.floor.deleteMany({ where: { organizationId: org } });
  });

  it('reports the raw `translations - code` update through $markWritten()', async () => {
    const floor = await db.floor.create({ data: { organizationId: org, number: 77 } });
    await db.doctor.create({
      data: {
        organizationId: org,
        floorId: floor.id,
        spec: 's',
        name: 'n',
        hours,
        translations: { de: { name: 'x' } },
      },
    });
    await addDe();
    const client = scoped();
    const marked = vi.spyOn(client, '$markWritten');
    const report = await deleteLanguage(client, org, 'de');
    expect(report.doctors).toBe(1);
    expect(marked).toHaveBeenCalledTimes(1);
    const row = await db.doctor.findFirstOrThrow({ where: { organizationId: org } });
    expect(row.translations).toEqual({});
  });

  it('does not report a raw write when no row held the language', async () => {
    await addDe();
    const client = scoped();
    const marked = vi.spyOn(client, '$markWritten');
    const report = await deleteLanguage(client, org, 'de');
    expect(report).toEqual({ doctors: 0, floors: 0, organization: 0, rotation: 0 });
    expect(marked).not.toHaveBeenCalled();
  });
});
