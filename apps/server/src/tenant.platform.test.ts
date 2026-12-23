// Platform data model (ADR 0017) seen through the tenant client: isolation of Entitlement, platform
// tables refused, platform journal rows invisible.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { purgeAuditLog } from '../../../tests/support/purge-platform-audit.js';
import { createPrisma } from './db.js';
import { Prisma } from './generated/prisma/client.js';
import { forOrganization, PLATFORM_ONLY_MODELS, TENANT_MODELS, type WriteHooks } from './tenant.js';

const db = createPrisma();
const ids = { a: '', b: '', entA: '', entB: '', platformRow: '', clientRow: '' };
const onWrite = vi.fn<WriteHooks['onWrite']>();
const a = () => forOrganization(db, ids.a, { onWrite });
const limits = { screens: 5, branches: 1, users: 3 };
const entitlement = (organizationId: string) => ({
  organizationId,
  productCode: 'medical',
  limits,
  startsAt: new Date('2026-01-01T00:00:00Z'),
  endsAt: new Date('2027-01-01T00:00:00Z'),
  status: 'active' as const,
  createdBy: 'test',
});

beforeAll(async () => {
  ids.a = (await db.organization.create({ data: { name: 'platform-tenant A' } })).id;
  ids.b = (await db.organization.create({ data: { name: 'platform-tenant B' } })).id;
  ids.entA = (await db.entitlement.create({ data: entitlement(ids.a) })).id;
  ids.entB = (await db.entitlement.create({ data: entitlement(ids.b) })).id;
  const row = async (actorType: 'platform' | 'partner' | 'client' | 'system') =>
    (
      await db.auditLog.create({
        data: { organizationId: ids.a, actorType, actor: `by-${actorType}`, action: 'x' },
      })
    ).id;
  ids.platformRow = await row('platform');
  await row('partner');
  ids.clientRow = await row('client');
  await row('system');
});

afterAll(async () => {
  const orgs = [ids.a, ids.b];
  await purgeAuditLog(db, orgs);
  await db.entitlement.deleteMany({ where: { organizationId: { in: orgs } } });
  await db.organization.deleteMany({ where: { id: { in: orgs } } });
  await db.$disconnect();
});

describe('model classification', () => {
  it('every model is tenant-owned, platform-only or the tenant root', () => {
    for (const model of Object.values(Prisma.ModelName)) {
      const places = [
        model === 'Organization',
        TENANT_MODELS.has(model),
        PLATFORM_ONLY_MODELS.has(model),
      ].filter(Boolean);
      expect(places, `${model} must be classified exactly once`).toHaveLength(1);
    }
  });
});

describe('Entitlement through the tenant client', () => {
  it('reads only the own rows', async () => {
    expect((await a().entitlement.findMany()).map((e) => e.id)).toEqual([ids.entA]);
    expect(await a().entitlement.findUnique({ where: { id: ids.entB } })).toBeNull();
    expect(await a().entitlement.findFirst({ where: { organizationId: ids.b } })).toMatchObject({
      id: ids.entA,
    });
    expect(await a().entitlement.count()).toBe(1);
    expect(await a().entitlement.groupBy({ by: ['organizationId'] })).toEqual([
      { organizationId: ids.a },
    ]);
  });

  it('refuses every write, own rows included', async () => {
    const s = a().entitlement;
    const data = entitlement(ids.a);
    const where = { id: ids.entA };
    for (const write of [
      () => s.create({ data }),
      () => s.createMany({ data: [data] }),
      () => s.createManyAndReturn({ data: [data] }),
      () => s.update({ where, data: { note: 'x' } }),
      () => s.updateMany({ data: { note: 'x' } }),
      () => s.upsert({ where, create: data, update: { note: 'x' } }),
      () => s.delete({ where }),
      () => s.deleteMany(),
    ]) {
      await expect(write()).rejects.toThrow(/read-only/);
    }
    expect((await db.entitlement.findUniqueOrThrow({ where })).note).toBe('');
    expect(await db.entitlement.count({ where: { organizationId: ids.a } })).toBe(1);
  });

  it('cannot be written through a nested Organization update', async () => {
    await expect(
      a().organization.update({
        where: { id: ids.a },
        data: { entitlements: { deleteMany: {} } },
      }),
    ).rejects.toThrow(/not allowed/);
    await expect(a().organization.updateMany({ data: { auditLogs: {} } as never })).rejects.toThrow(
      /not allowed/,
    );
    expect(await db.entitlement.count({ where: { organizationId: ids.a } })).toBe(1);
  });
});

describe('platform-only columns of Organization', () => {
  it.each(['uuid', 'slug', 'maxBranches', 'maxScreens', 'maxUsers', 'partnerId'])(
    '%s cannot be written by a client',
    async (column) => {
      const data = { [column]: column.startsWith('max') ? 1000 : 'taken-over' };
      const before = await db.organization.findUniqueOrThrow({ where: { id: ids.a } });
      for (const write of [
        () => a().organization.update({ where: { id: ids.a }, data }),
        () => a().organization.updateMany({ data }),
        () => a().$transaction((tx) => tx.organization.updateMany({ data })),
      ]) {
        await expect(write()).rejects.toThrow(/not allowed/);
      }
      expect(await db.organization.findUniqueOrThrow({ where: { id: ids.a } })).toEqual(before);
    },
  );

  it('leaves the branding to the client and the caps readable', async () => {
    await a().organization.updateMany({
      data: { displayName: 'Поліклініка', brandColor: '#0a7d5c' },
    });
    expect(
      await a().organization.findFirst({ select: { displayName: true, maxScreens: true } }),
    ).toEqual({ displayName: 'Поліклініка', maxScreens: null });
  });
});

describe('platform-only models', () => {
  it('are refused for reads and writes', async () => {
    const s = a();
    for (const call of [
      () => s.product.findMany(),
      () => s.product.updateMany({ data: { name: 'x' } }),
      () => s.plan.findFirst(),
      () => s.plan.count(),
      () => s.platformUser.findMany(),
      () => s.platformUser.deleteMany(),
      () => s.platformSession.findFirst(),
      () => s.impersonationTicket.findMany(),
      () => s.impersonationTicket.deleteMany(),
      () => s.platformSetupToken.findMany(),
      () => s.platformSetupToken.deleteMany(),
      () => s.platformSetupToken.create({ data: {} as never }),
      () => s.$transaction((tx) => tx.platformUser.findMany()),
      // R2.2: the shared air-raid state of a region is not a clinic's data (ADR 0039).
      () => s.alertState.findMany(),
      () => s.alertState.count(),
      () => s.alertState.deleteMany(),
      () => s.alertState.upsert({ where: { regionId: '22' }, create: {} as never, update: {} }),
    ]) {
      await expect(call()).rejects.toThrow(/platform-only/);
    }
  });

  it('the internal notes of the team and the knowledge base are out of reach, also through a relation (ADR 0047)', async () => {
    const s = a();
    for (const call of [
      () => s.supportNote.findMany(),
      () => s.supportNote.count(),
      () => s.supportNote.create({ data: {} as never }),
      () => s.supportNote.deleteMany(),
      () => s.kbArticle.findMany(),
      () => s.kbArticle.create({ data: {} as never }),
      () => s.$transaction((tx) => tx.kbArticle.findMany()),
    ]) {
      await expect(call()).rejects.toThrow(/platform-only/);
    }
    // The notes have no relation at all, so no include or select can reach them from a request.
    await expect(s.supportTicket.findMany({ include: { notes: true } as never })).rejects.toThrow();
  });
});

describe('AuditLog through the tenant client', () => {
  it('shows only client and system rows, whatever the caller filters by', async () => {
    const s = a().auditLog;
    const actors = (rows: { actor: string }[]) => rows.map((r) => r.actor).sort();
    expect(actors(await s.findMany())).toEqual(['by-client', 'by-system']);
    expect(await s.findMany({ where: { actorType: 'platform' } })).toEqual([]);
    expect(await s.findMany({ where: { AND: { actorType: 'partner' } } })).toEqual([]);
    expect(actors(await s.findMany({ where: { OR: [{ action: 'x' }] } }))).toEqual([
      'by-client',
      'by-system',
    ]);
    expect(await s.findUnique({ where: { id: ids.platformRow } })).toBeNull();
    expect(await s.findFirst({ where: { id: ids.platformRow } })).toBeNull();
    expect(await s.count()).toBe(2);
    expect((await s.aggregate({ _count: true }))._count).toBe(2);
    expect((await s.groupBy({ by: ['actorType'] })).map((g) => g.actorType).sort()).toEqual([
      'client',
      'system',
    ]);
  });

  it('cannot be read through a relation, which would skip the filter', async () => {
    const s = a();
    for (const call of [
      () => s.organization.findFirst({ include: { auditLogs: true } }),
      () => s.organization.findMany({ select: { auditLogs: { select: { ip: true } } } }),
      () => s.organization.findFirst({ include: { _count: { select: { auditLogs: true } } } }),
      () => s.entitlement.findMany({ include: { organization: { include: { auditLogs: true } } } }),
      () => s.organization.findUnique({ where: { id: ids.a } }).auditLogs(),
      () => s.organization.findMany({ where: { auditLogs: { some: { actorType: 'platform' } } } }),
    ]) {
      await expect(call()).rejects.toThrow(/journal/);
    }
  });

  it('refuses to write a platform or partner row', async () => {
    for (const actorType of ['platform', 'partner'] as const) {
      const data = { organizationId: '', actor: 'forged', action: 'x', actorType };
      await expect(a().auditLog.create({ data })).rejects.toThrow(/actorType/);
      await expect(a().auditLog.createMany({ data: [data] })).rejects.toThrow(/actorType/);
    }
    expect(await db.auditLog.count({ where: { actor: 'forged' } })).toBe(0);
  });

  it('refuses impersonatedBy: only the platform may attribute a row to support', async () => {
    const data = { organizationId: '', actor: 'forged', action: 'forged', impersonatedBy: 'p1' };
    await expect(a().auditLog.create({ data })).rejects.toThrow(/impersonatedBy/);
    await expect(a().auditLog.createMany({ data: [data] })).rejects.toThrow(/impersonatedBy/);
    await expect(a().auditLog.createManyAndReturn({ data: [data] })).rejects.toThrow();
    await expect(a().$transaction((tx) => tx.auditLog.create({ data }))).rejects.toThrow(
      /impersonatedBy/,
    );
    expect(await db.auditLog.count({ where: { action: 'forged' } })).toBe(0);
  });
});

describe('realtime', () => {
  it('reading entitlements never notifies the boards', async () => {
    onWrite.mockClear();
    await a().entitlement.findMany();
    expect(onWrite).not.toHaveBeenCalled();
  });
});
