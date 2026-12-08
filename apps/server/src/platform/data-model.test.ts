// Database rules of the platform data model (ADR 0017): constraints, the one-open-entitlement index
// and the immutable platform journal. These hold even for the unscoped client.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { purgeAuditLog } from '../../../../tests/support/purge-platform-audit.js';
import { createPrisma } from '../db.js';
import type { Prisma } from '../generated/prisma/client.js';

const db = createPrisma();
const MAIL = 'data-model@platform.test';
let org = '';

const entitlement = (
  over: Partial<Prisma.EntitlementUncheckedCreateInput> = {},
): Prisma.EntitlementUncheckedCreateInput => ({
  organizationId: org,
  productCode: 'medical',
  limits: { screens: 5, branches: 1, users: 3 },
  startsAt: new Date('2026-01-01T00:00:00Z'),
  endsAt: new Date('2027-01-01T00:00:00Z'),
  status: 'active',
  createdBy: 'test',
  ...over,
});

beforeAll(async () => {
  org = (await db.organization.create({ data: { name: 'data-model org' } })).id;
});
afterAll(async () => {
  await purgeAuditLog(db, [org], [MAIL]);
  await db.platformUser.deleteMany({ where: { email: MAIL } });
  await db.entitlement.deleteMany({ where: { organizationId: org } });
  await db.organization.deleteMany({ where: { id: org } });
  await db.$disconnect();
});

describe('Product reference data', () => {
  it('has the five products, only medical on sale', async () => {
    const rows = await db.product.findMany({ orderBy: { code: 'asc' } });
    expect(rows.map((p) => [p.code, p.status])).toEqual([
      ['culture', 'draft'],
      ['education', 'draft'],
      ['medical', 'on_sale'],
      ['sport', 'draft'],
      ['transport', 'draft'],
    ]);
  });
});

describe('Organization', () => {
  it('starts with empty contacts and no edrpou', async () => {
    const row = await db.organization.findUniqueOrThrow({ where: { id: org } });
    expect(row).toMatchObject({ edrpou: null, contacts: {} });
  });

  it('accepts an 8 or 10 digit code and an object of contacts only', async () => {
    const set = (data: Prisma.OrganizationUpdateInput) =>
      db.organization.update({ where: { id: org }, data });
    for (const edrpou of ['', '1234567', '123456789', 'abcdefgh']) {
      await expect(set({ edrpou })).rejects.toThrow();
    }
    await expect(set({ contacts: [] })).rejects.toThrow();
    await expect(set({ edrpou: '1234567890' })).resolves.toBeTruthy();
    await expect(set({ edrpou: '12345678', contacts: { phone: '+380' } })).resolves.toBeTruthy();
  });
});

describe('Entitlement', () => {
  it('rejects bad limits, options, dates, price and discount', async () => {
    const bad: Partial<Prisma.EntitlementUncheckedCreateInput>[] = [
      { limits: {} },
      { limits: [] },
      { limits: { screens: 1, branches: 1 } },
      { limits: { screens: -1, branches: 1, users: 1 } },
      { limits: { screens: 1.5, branches: 1, users: 1 } },
      { limits: { screens: '1', branches: 1, users: 1 } },
      { options: ['queue', 'video'] },
      { endsAt: new Date('2025-01-01T00:00:00Z') },
      { endsAt: new Date('2026-01-01T00:00:00Z') },
      { priceKop: -1 },
      { discountPct: -1 },
      { discountPct: 101 },
      { productCode: 'unknown' },
      { planId: 'no-such-plan' },
    ];
    for (const over of bad) {
      await expect(
        db.entitlement.create({ data: entitlement(over) }),
        JSON.stringify(over),
      ).rejects.toThrow();
    }
    expect(await db.entitlement.count({ where: { organizationId: org } })).toBe(0);
  });

  it('allows one non-closed entitlement per organization and product', async () => {
    const first = await db.entitlement.create({
      data: entitlement({ options: ['queue', 'widget', 'api', 'branding'] }),
    });
    for (const status of ['trial', 'active', 'past_due', 'suspended'] as const) {
      await expect(db.entitlement.create({ data: entitlement({ status }) })).rejects.toThrow(
        /Unique constraint/,
      );
    }
    // Closed ones are history: any number of them, next to the open one.
    await db.entitlement.create({ data: entitlement({ status: 'closed' }) });
    await db.entitlement.create({ data: entitlement({ status: 'closed' }) });
    // Another product is another slot.
    await db.entitlement.create({ data: entitlement({ productCode: 'sport' }) });
    await db.entitlement.update({ where: { id: first.id }, data: { status: 'closed' } });
    await expect(db.entitlement.create({ data: entitlement() })).resolves.toBeTruthy();
    // A closed row cannot be reopened while another one is open.
    await expect(
      db.entitlement.update({ where: { id: first.id }, data: { status: 'active' } }),
    ).rejects.toThrow(/Unique constraint/);
  });

  it('keeps the organization from being deleted', async () => {
    await expect(db.organization.delete({ where: { id: org } })).rejects.toThrow();
  });
});

describe('Plan', () => {
  const plan = (
    over: Partial<Prisma.PlanUncheckedCreateInput> = {},
  ): Prisma.PlanUncheckedCreateInput => ({
    id: 'plan_data_model',
    name: 'data-model plan',
    productCodes: ['medical'],
    priceKind: 'per_org',
    priceKop: 0,
    period: 'month',
    limits: { screens: 0, branches: 0, users: 0 },
    ...over,
  });

  it('rejects bad limits, options, products and price', async () => {
    const bad: Partial<Prisma.PlanUncheckedCreateInput>[] = [
      { limits: {} },
      { limits: { screens: 1, branches: 1 } },
      { limits: { screens: -1, branches: 1, users: 1 } },
      { limits: { screens: '1', branches: 1, users: 1 } },
      { defaultOptions: ['video'] },
      { productCodes: [] },
      { priceKop: -1 },
    ];
    for (const over of bad) {
      await expect(db.plan.create({ data: plan(over) }), JSON.stringify(over)).rejects.toThrow();
    }
  });

  it('cannot be deleted while an entitlement refers to it', async () => {
    const row = await db.plan.create({ data: plan() });
    const granted = await db.entitlement.create({
      data: entitlement({ planId: row.id, status: 'closed' }),
    });
    await expect(db.plan.delete({ where: { id: row.id } })).rejects.toThrow();
    await db.entitlement.delete({ where: { id: granted.id } });
    await expect(db.plan.delete({ where: { id: row.id } })).resolves.toBeTruthy();
  });
});

describe('PlatformUser and PlatformSession', () => {
  const user = { email: MAIL, passwordHash: 'x', role: 'owner' as const, totpSecretEnc: 'x' };

  it('keeps emails lower case and unique; sessions go with the user', async () => {
    await expect(
      db.platformUser.create({ data: { ...user, email: MAIL.toUpperCase() } }),
    ).rejects.toThrow();
    const u = await db.platformUser.create({ data: user });
    expect(u).toMatchObject({
      name: '',
      failedAttempts: 0,
      lastTotpStep: 0,
      lockedUntil: null,
      disabledAt: null,
    });
    await expect(db.platformUser.create({ data: user })).rejects.toThrow(/Unique constraint/);
    const session = { userId: u.id, tokenHash: 'data-model-hash', expiresAt: new Date() };
    await db.platformSession.create({ data: session });
    await expect(db.platformSession.create({ data: session })).rejects.toThrow(/Unique/);
    await db.platformUser.delete({ where: { id: u.id } });
    expect(await db.platformSession.count({ where: { userId: u.id } })).toBe(0);
  });
});

describe('platform journal rows are immutable', () => {
  const platform = () =>
    db.auditLog.create({
      data: {
        organizationId: org,
        actorType: 'platform',
        actor: MAIL,
        action: 'entitlement_grant',
        before: { status: 'trial' },
        after: { status: 'active' },
        reason: 'contract',
      },
    });

  it('refuses update and delete, also through the unscoped client', async () => {
    const row = await platform();
    const where = { id: row.id };
    for (const write of [
      () => db.auditLog.update({ where, data: { reason: 'other' } }),
      () => db.auditLog.update({ where, data: { actorType: 'client' } }),
      () => db.auditLog.updateMany({ where, data: { actor: 'x' } }),
      () => db.auditLog.delete({ where }),
      () => db.auditLog.deleteMany({ where: { organizationId: org } }),
      () => db.$executeRawUnsafe('TRUNCATE "AuditLog"'),
    ]) {
      await expect(write()).rejects.toThrow(/platform audit rows are immutable/);
    }
    expect(await db.auditLog.findUniqueOrThrow({ where })).toMatchObject({ reason: 'contract' });
  });

  it('refuses to turn another row into a platform row', async () => {
    const row = await db.auditLog.create({
      data: { organizationId: org, actor: 'client', action: 'update' },
    });
    expect(row.actorType).toBe('client');
    await expect(
      db.auditLog.update({ where: { id: row.id }, data: { actorType: 'platform' } }),
    ).rejects.toThrow(/immutable/);
    // Other rows stay deletable: the retention cleanup removes client and system rows.
    await expect(db.auditLog.delete({ where: { id: row.id } })).resolves.toBeTruthy();
  });

  it('needs an organization for client rows only', async () => {
    const data = { organizationId: null, actor: MAIL, action: 'x' };
    await expect(db.auditLog.create({ data })).rejects.toThrow();
    await expect(
      db.auditLog.create({ data: { ...data, actorType: 'platform' } }),
    ).resolves.toMatchObject({ organizationId: null });
  });
});
