// entitlements.check (ADR 0017, 0019): status x need, effective limits, branches, startsAt, cache.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createPrisma, type PrismaClient } from '../../db.js';
import type { Prisma } from '../../generated/prisma/client.js';
import {
  createEntitlements,
  invalidateEntitlements,
  type CheckResult,
  type EntitlementNeed,
} from './index.js';

let db: PrismaClient;
let org: string;
let other: string;
let branch: string;
let branch2: string;
const NOW = Date.UTC(2026, 5, 10, 12);
let now = NOW;
const check = (need: EntitlementNeed, context?: { branchId?: string }, organizationId = org) =>
  createEntitlements({ db, clock: () => now }).check(organizationId, 'medical', need, context);

const OK: CheckResult = { ok: true };
const no = (reason: string, limit?: number) => ({
  ok: false,
  reason,
  ...(limit === undefined ? {} : { limit }),
});

async function grant(over: Partial<Prisma.EntitlementUncheckedCreateInput> = {}) {
  await db.entitlement.create({
    data: {
      organizationId: org,
      productCode: 'medical',
      limits: { screens: 2, branches: 2, users: 2 },
      options: ['queue'],
      startsAt: new Date(NOW - 86_400_000),
      endsAt: new Date(NOW + 86_400_000),
      status: 'active',
      createdBy: 'system',
      ...over,
    },
  });
  invalidateEntitlements(org);
}
const caps = async (data: Prisma.OrganizationUpdateInput) => {
  await db.organization.update({ where: { id: org }, data });
  invalidateEntitlements(org);
};
const screens = (n: number, organizationId = org) =>
  db.screen.createMany({
    data: Array.from({ length: n }, (_, i) => ({ organizationId, name: `s${i}` })),
  });

beforeAll(async () => {
  db = createPrisma();
  org = (await db.organization.create({ data: { name: 'ent clinic' } })).id;
  other = (await db.organization.create({ data: { name: 'ent other' } })).id;
  branch = (await db.branch.create({ data: { organizationId: org, name: 'A' } })).id;
  branch2 = (await db.branch.create({ data: { organizationId: org, name: 'B' } })).id;
}, 600_000);
beforeEach(async () => {
  now = NOW;
  await db.entitlement.deleteMany({ where: { organizationId: { in: [org, other] } } });
  await db.screen.deleteMany({ where: { organizationId: { in: [org, other] } } });
  await caps({ maxScreens: null, maxUsers: null, maxBranches: null });
});
afterAll(async () => {
  const where = { organizationId: { in: [org, other] } };
  await db.entitlement.deleteMany({ where });
  await db.screen.deleteMany({ where });
  await db.branch.deleteMany({ where });
  await db.organization.deleteMany({ where: { id: { in: [org, other] } } });
  await db.$disconnect();
});

const NEEDS: EntitlementNeed[] = [
  'read',
  'write',
  'option:queue',
  'option:widget',
  'option:api',
  'option:branding',
  'limit:screens',
  'limit:branches',
  'limit:users',
];

/** Expected answer of every need while the limits are not reached (the org owns two branches). */
function expected(status: string, need: EntitlementNeed): CheckResult | ReturnType<typeof no> {
  if (status === 'none') return no('no_access');
  if (status === 'closed') return no('closed');
  if (need === 'limit:branches') return no('limit_reached', 2);
  if (status === 'suspended') return need === 'read' ? OK : no('suspended');
  if (need.startsWith('option:') && need !== 'option:queue') return no('option_disabled');
  return OK;
}

describe('status x need', () => {
  const cases = ['none', 'trial', 'active', 'past_due', 'suspended', 'closed'].flatMap((status) =>
    NEEDS.map((need) => [status, need] as const),
  );
  it.each(cases)('%s / %s', async (status, need) => {
    if (status !== 'none') await grant({ status: status as 'active' });
    expect(await check(need)).toEqual(expected(status, need));
  });
});

describe('limits', () => {
  it.each([
    ['cap only', 1, null, 1],
    ['entitlement only', null, 3, 3],
    ['cap is stricter', 1, 3, 1],
    ['entitlement is stricter', 5, 3, 3],
    ['zero allows nothing', 0, 3, 0],
  ])('%s', async (_name, maxScreens, limit, effective) => {
    await caps({ maxScreens });
    // A granted access always has all three numbers (database CHECK); "cap only" has no access.
    if (limit !== null) await grant({ limits: { screens: limit, branches: 9, users: 9 } });
    if (effective > 0) {
      await screens(effective - 1);
      expect(await check('limit:screens')).toEqual(limit === null ? no('no_access') : OK);
      await screens(1);
    }
    expect(await check('limit:screens')).toEqual(no('limit_reached', effective));
  });

  it('is unlimited without a cap and without an entitlement', async () => {
    await screens(5);
    expect(await check('limit:screens')).toEqual(no('no_access'));
  });

  it('applies the organization cap without any entitlement', async () => {
    await caps({ maxScreens: 1 });
    expect(await check('limit:screens')).toEqual(no('no_access'));
    await screens(1);
    expect(await check('limit:screens')).toEqual(no('limit_reached', 1));
  });

  it('counts only the objects of the organization', async () => {
    await grant();
    await screens(5, other);
    expect(await check('limit:screens')).toEqual(OK);
  });

  it('applies the organization cap when the access is closed', async () => {
    await grant({ status: 'closed' });
    await caps({ maxScreens: 1 });
    expect(await check('limit:screens')).toEqual(no('closed'));
    await screens(1);
    expect(await check('limit:screens')).toEqual(no('limit_reached', 1));
    expect(await check('write')).toEqual(no('closed'));
  });

  it('reports a reached limit before the suspension', async () => {
    await grant({ status: 'suspended' });
    await screens(2);
    expect(await check('limit:screens')).toEqual(no('limit_reached', 2));
  });
});

describe('several rows of one product', () => {
  const closed = { status: 'closed', limits: { screens: 0, branches: 0, users: 0 } } as const;
  it('the open access wins over the closed history', async () => {
    await grant(closed);
    await grant();
    expect(await check('write')).toEqual(OK);
    expect(await check('limit:screens')).toEqual(OK);
  });

  it('does not read the access of another product or organization', async () => {
    await grant({ productCode: 'education', status: 'closed' });
    expect(await check('write')).toEqual(no('no_access'));
    await grant();
    expect(await check('write', undefined, other)).toEqual(no('no_access'));
  });
});

describe('startsAt', () => {
  it('begins exactly at startsAt', async () => {
    await grant({ startsAt: new Date(NOW + 1000), endsAt: new Date(NOW + 86_400_000) });
    now = NOW + 999;
    for (const need of ['read', 'write', 'option:queue', 'limit:screens'] as const) {
      expect(await check(need), need).toEqual(no('not_started'));
    }
    now = NOW + 1000;
    expect(await check('write')).toEqual(OK);
  });

  it('already holds the limits of a granted access', async () => {
    await grant({ startsAt: new Date(NOW + 1000) });
    await screens(2);
    expect(await check('limit:screens')).toEqual(no('limit_reached', 2));
  });
});

describe('branches', () => {
  it('refuses a branch outside the access', async () => {
    await grant({ branchIds: [branch] });
    for (const need of ['read', 'write', 'option:queue', 'limit:screens'] as const) {
      expect(await check(need, { branchId: branch }), need).toEqual(OK);
      expect(await check(need, { branchId: branch2 }), need).toEqual(no('branch_not_allowed'));
    }
  });

  it('allows every branch when the list is empty, and a row without a branch', async () => {
    await grant();
    expect(await check('write', { branchId: branch2 })).toEqual(OK);
    await db.entitlement.updateMany({ where: { organizationId: org }, data: { branchIds: ['x'] } });
    invalidateEntitlements(org);
    expect(await check('write')).toEqual(OK);
  });
});

describe('cache', () => {
  it('keeps the answer for 60 seconds', async () => {
    await grant();
    expect(await check('write')).toEqual(OK);
    await db.entitlement.updateMany({
      where: { organizationId: org },
      data: { status: 'suspended' },
    });
    now = NOW + 59_999;
    expect(await check('write')).toEqual(OK);
    now = NOW + 60_000;
    expect(await check('write')).toEqual(no('suspended'));
  });

  it('is dropped by invalidateEntitlements', async () => {
    await grant();
    expect(await check('write')).toEqual(OK);
    await db.entitlement.updateMany({ where: { organizationId: org }, data: { status: 'closed' } });
    invalidateEntitlements(org);
    expect(await check('write')).toEqual(no('closed'));
  });

  it('never caches usage: the count is always live', async () => {
    await grant();
    expect(await check('limit:screens')).toEqual(OK);
    await screens(2);
    expect(await check('limit:screens')).toEqual(no('limit_reached', 2));
  });
});

describe('state', () => {
  const state = () => createEntitlements({ db, clock: () => now }).state(org, 'medical');

  it('is none without any access', async () => {
    expect(await state()).toEqual({ status: 'none', startsAt: null, endsAt: null });
  });

  it.each(['trial', 'active', 'past_due', 'suspended'] as const)('reads %s', async (status) => {
    await grant({ status });
    expect(await state()).toEqual({
      status,
      startsAt: new Date(NOW - 86_400_000),
      endsAt: new Date(NOW + 86_400_000),
    });
  });

  it('is closed when only closed rows exist, with the end of the latest', async () => {
    await grant({ status: 'closed', endsAt: new Date(NOW + 1000) });
    await grant({
      status: 'closed',
      startsAt: new Date(NOW - 5 * 86_400_000),
      endsAt: new Date(NOW + 5000),
    });
    expect(await state()).toMatchObject({ status: 'closed', endsAt: new Date(NOW + 5000) });
  });

  it('prefers the open row over the closed history, and has no end without a subscription', async () => {
    await grant({ status: 'closed' });
    await grant({ kind: 'no_subscription', endsAt: null });
    expect(await state()).toMatchObject({ status: 'active', endsAt: null });
  });
});
