import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createPrisma } from '../db.js';
import { DEMO_PLANS, seedPlatform } from './seed.js';

const db = createPrisma();
const NOW = new Date('2026-12-08T10:00:00Z');
let org = '';

beforeAll(async () => {
  org = (await db.organization.create({ data: { name: 'platform-seed org' } })).id;
});
afterAll(async () => {
  await db.entitlement.deleteMany({ where: { organizationId: org } });
  await db.organization.deleteMany({ where: { id: org } });
  await db.$disconnect();
});

const own = () => db.entitlement.findMany({ where: { organizationId: org } });

describe('seedPlatform', () => {
  it('seeds neither tariffs nor an access in production', async () => {
    const upsert = vi.spyOn(db.plan, 'upsert');
    vi.stubEnv('NODE_ENV', 'production');
    try {
      await seedPlatform(db, org, NOW);
    } finally {
      vi.unstubAllEnvs();
    }
    expect(upsert).not.toHaveBeenCalled();
    upsert.mockRestore();
    expect(await own()).toEqual([]);
  });

  it('creates the demo plans and an active medical entitlement for about a year', async () => {
    await seedPlatform(db, org, NOW);
    const [row, ...rest] = await own();
    expect(rest).toEqual([]);
    expect(row).toMatchObject({
      productCode: 'medical',
      status: 'active',
      startsAt: NOW,
      endsAt: new Date('2027-12-08T10:00:00Z'),
      createdBy: 'system',
    });
    expect((row!.limits as { screens: number }).screens).toBeGreaterThanOrEqual(10);
    const plans = await db.plan.findMany({
      where: { id: { in: DEMO_PLANS.map((p) => p.id) } },
      orderBy: { priceKop: 'asc' },
    });
    expect(plans.map((p) => [p.name, p.priceKind, p.period, p.priceKop])).toEqual([
      ['Мережа', 'per_screen', 'month', 19_000],
      ['Заклад', 'per_screen', 'month', 25_000],
      ['Старт', 'per_org', 'month', 49_000],
      ['Старт', 'per_org', 'year', 490_000],
    ]);
  });

  it('is idempotent and keeps edits of plans and entitlement', async () => {
    const planId = DEMO_PLANS[0]!.id;
    await db.plan.update({ where: { id: planId }, data: { priceKop: 1 } });
    await db.entitlement.updateMany({
      where: { organizationId: org },
      data: { status: 'suspended', note: 'edited' },
    });
    await seedPlatform(db, org, new Date('2028-01-01T00:00:00Z'));
    expect(await own()).toMatchObject([{ status: 'suspended', note: 'edited' }]);
    expect((await db.plan.findUniqueOrThrow({ where: { id: planId } })).priceKop).toBe(1);
    await db.plan.update({ where: { id: planId }, data: { priceKop: DEMO_PLANS[0]!.priceKop } });
  });

  it('does not grant a new one after the access was closed', async () => {
    await db.entitlement.updateMany({ where: { organizationId: org }, data: { status: 'closed' } });
    await seedPlatform(db, org, NOW);
    expect(await own()).toMatchObject([{ status: 'closed' }]);
  });
});
