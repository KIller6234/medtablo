// Demo platform data (ADR 0017): tariffs from docs/platform/PRICING.md and the pilot's access.
// Idempotent, and it never overwrites what was edited in the superadmin.
import type { Prisma } from '../generated/prisma/client.js';
import type { PrismaClient } from '../db.js';

type DemoPlan = Prisma.PlanCreateInput & { id: string; priceKop: number };

const START = {
  name: 'Старт',
  productCodes: ['medical'],
  priceKind: 'per_org',
  limits: { screens: 2, branches: 1, users: 3 },
  defaultOptions: [],
} satisfies Partial<DemoPlan>;

export const DEMO_PLANS: DemoPlan[] = [
  { ...START, id: 'plan_demo_start_month', period: 'month', priceKop: 49_000 },
  { ...START, id: 'plan_demo_start_year', period: 'year', priceKop: 490_000 },
  {
    id: 'plan_demo_zaklad',
    name: 'Заклад',
    productCodes: ['medical'],
    priceKind: 'per_screen',
    period: 'month',
    priceKop: 25_000,
    limits: { screens: 10, branches: 3, users: 10 },
    defaultOptions: ['queue'],
  },
  {
    id: 'plan_demo_merezha',
    name: 'Мережа',
    productCodes: ['medical'],
    priceKind: 'per_screen',
    period: 'month',
    priceKop: 19_000,
    limits: { screens: 100, branches: 50, users: 100 },
    defaultOptions: ['queue', 'widget', 'api'],
  },
];

/**
 * Does nothing in production: demo tariffs are not real ones, and an access with an end date would
 * take the installation out of the "no entitlement = unlimited" state (ADR 0017).
 *
 * `organizationId`: the pilot. It gets one active medical access for a year, only if it never had a
 * medical one (a closed or edited access stays as the superadmin left it).
 */
export async function seedPlatform(
  db: PrismaClient,
  organizationId: string,
  now: Date = new Date(),
): Promise<void> {
  if (process.env.NODE_ENV === 'production') return;
  for (const plan of DEMO_PLANS) {
    await db.plan.upsert({ where: { id: plan.id }, update: {}, create: plan });
  }
  const granted = await db.entitlement.count({ where: { organizationId, productCode: 'medical' } });
  if (granted > 0) return;
  const endsAt = new Date(now);
  endsAt.setUTCFullYear(endsAt.getUTCFullYear() + 1);
  await db.entitlement.create({
    data: {
      organizationId,
      productCode: 'medical',
      limits: { screens: 50, branches: 5, users: 50 },
      options: ['queue'],
      startsAt: now,
      endsAt,
      status: 'active',
      note: 'Пілотний заклад (демо-дані)',
      createdBy: 'system',
    },
  });
}
