// The daily status job (ДП-3): boundaries on a controlled clock, repeated runs, several clients,
// a big batch, and the journal / cache side effects.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPrisma, type PrismaClient } from '../db.js';
import type { Prisma } from '../generated/prisma/client.js';
import { endOfKyivDay, startOfKyivDay } from '../platform/clients/dates.js';
import { createEntitlements, invalidateEntitlements } from '../platform/entitlements/index.js';
import { msUntilNextRun, runAccessStatusJob } from './access-status.js';

let db: PrismaClient;
const orgs: string[] = [];
const OPTS = { graceDays: 7, autoCloseAfterDays: null };
const at = (day: string, extra = 0) => endOfKyivDay(day).getTime() + 1 + extra;

async function org(): Promise<string> {
  const id = (await db.organization.create({ data: { name: 'job clinic' } })).id;
  orgs.push(id);
  return id;
}
async function grant(
  organizationId: string,
  status: 'trial' | 'active' | 'past_due' | 'suspended' | 'closed',
  endsOn: string | null,
  over: Partial<Prisma.EntitlementUncheckedCreateInput> = {},
) {
  return db.entitlement.create({
    data: {
      organizationId,
      productCode: 'medical',
      limits: { screens: 1, branches: 1, users: 1 },
      startsAt: startOfKyivDay('2026-01-01'),
      endsAt: endsOn === null ? null : endOfKyivDay(endsOn),
      kind: endsOn === null ? 'no_subscription' : 'subscription',
      status,
      createdBy: 'system',
      ...over,
    },
  });
}
const run = (now: number, extra: Partial<Parameters<typeof runAccessStatusJob>[0]> = {}) =>
  runAccessStatusJob({ db, clock: () => now, ...OPTS, organizationIds: orgs, ...extra });
const status = async (id: string) =>
  (await db.entitlement.findUniqueOrThrow({ where: { id } })).status;
const rows = (organizationId: string) =>
  db.auditLog.findMany({ where: { organizationId }, orderBy: { createdAt: 'asc' } });

beforeAll(async () => {
  db = createPrisma();
  await db.$queryRaw`select 1`;
}, 600_000);
beforeEach(async () => {
  await db.entitlement.deleteMany({ where: { organizationId: { in: orgs } } });
  await db.auditLog.deleteMany({ where: { organizationId: { in: orgs } } });
});
afterAll(async () => {
  await db.entitlement.deleteMany({ where: { organizationId: { in: orgs } } });
  await db.auditLog.deleteMany({ where: { organizationId: { in: orgs } } });
  await db.organization.deleteMany({ where: { id: { in: orgs } } });
  await db.$disconnect();
});

describe('transitions', () => {
  it('does nothing on the last day, moves to past_due right after it', async () => {
    const o = await org();
    const e = await grant(o, 'active', '2027-01-10');
    expect(await run(at('2027-01-10', -1))).toMatchObject({ changed: 0 });
    expect(await status(e.id)).toBe('active');
    expect(await run(at('2027-01-10'))).toMatchObject({ changed: 1 });
    expect(await status(e.id)).toBe('past_due');
  });

  it('suspends after the grace period and walks trial all the way when it was down', async () => {
    const o = await org();
    const a = await grant(o, 'past_due', '2027-01-10');
    const o2 = await org();
    const t = await grant(o2, 'trial', '2027-01-10');
    await run(at('2027-01-17', -1));
    expect(await status(a.id)).toBe('past_due');
    await run(at('2027-01-17'));
    expect(await status(a.id)).toBe('suspended');
    expect(await status(t.id)).toBe('suspended');
  });

  it('never touches closed, endless or already suspended accesses, nor closes by default', async () => {
    const o = await org();
    const closed = await grant(o, 'closed', '2027-01-10');
    const o2 = await org();
    const endless = await grant(o2, 'active', null);
    const o3 = await org();
    const susp = await grant(o3, 'suspended', '2027-01-10');
    expect(await run(at('2030-01-01'))).toMatchObject({ changed: 0 });
    expect([await status(closed.id), await status(endless.id), await status(susp.id)]).toEqual([
      'closed',
      'active',
      'suspended',
    ]);
  });

  it('closes a suspended access only when configured', async () => {
    const o = await org();
    const e = await grant(o, 'suspended', '2027-01-10');
    await run(at('2027-02-09'), { autoCloseAfterDays: 30 });
    expect(await status(e.id)).toBe('closed');
  });
});

describe('repeat and concurrency', () => {
  it('is idempotent: a second run changes nothing and writes no second row', async () => {
    const o = await org();
    await grant(o, 'active', '2027-01-10');
    const now = at('2027-01-11');
    expect(await run(now)).toMatchObject({ changed: 1 });
    expect(await run(now)).toMatchObject({ changed: 0 });
    expect(await rows(o)).toHaveLength(1);
  });

  it('two runs at once change a row only once', async () => {
    const o = await org();
    const e = await grant(o, 'active', '2027-01-10');
    const now = at('2027-01-11');
    const [a, b] = await Promise.all([run(now), run(now)]);
    expect(a.changed + b.changed).toBe(1);
    expect(await status(e.id)).toBe('past_due');
    expect(await rows(o)).toHaveLength(1);
  });

  it('skips a row that was changed by hand between the read and the update', async () => {
    const o = await org();
    const e = await grant(o, 'active', '2027-01-10');
    const result = await run(at('2027-01-11'), {
      beforeUpdate: async () => {
        await db.entitlement.update({ where: { id: e.id }, data: { status: 'suspended' } });
      },
    });
    expect(result).toMatchObject({ changed: 0, skipped: 1 });
    expect(await status(e.id)).toBe('suspended');
    expect(await rows(o)).toHaveLength(0);
  });
});

describe('journal and cache', () => {
  it('writes a system row with before, after and a reason, and drops the cache', async () => {
    const o = await org();
    const e = await grant(o, 'active', '2027-01-10');
    const now = at('2027-01-11');
    const ent = createEntitlements({ db, clock: () => now });
    expect(await ent.check(o, 'medical', 'write')).toEqual({ ok: true });
    await grant(await org(), 'active', '2027-01-10');
    const sp = vi.fn(invalidateEntitlements);
    await run(now, { onChanged: sp });
    expect(sp).toHaveBeenCalledWith(o);
    expect(await ent.state(o, 'medical')).toMatchObject({ status: 'past_due' });
    const [log] = await rows(o);
    expect(log).toMatchObject({
      actorType: 'system',
      actor: 'system',
      userId: null,
      action: 'entitlement.status_auto',
      entity: 'entitlement',
      entityId: e.id,
      organizationId: o,
      before: { productCode: 'medical', status: 'active' },
      after: { productCode: 'medical', status: 'past_due' },
    });
    expect(log!.reason).toMatch(/Автоматично/);
  });
});

describe('many clients and the cap', () => {
  it('handles several clients, and stops at the cap reporting that more is waiting', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 5; i += 1) ids.push((await grant(await org(), 'active', '2027-01-10')).id);
    const first = await run(at('2027-01-11'), { maxPerRun: 2, batchSize: 2 });
    expect(first).toMatchObject({ changed: 2, more: true });
    const rest = await run(at('2027-01-11'), { maxPerRun: 100, batchSize: 2 });
    expect(rest).toMatchObject({ changed: 3, more: false });
    expect(await Promise.all(ids.map(status))).toEqual(Array(5).fill('past_due'));
  });

  it('keeps going when one row fails', async () => {
    const a = await grant(await org(), 'active', '2027-01-10');
    const b = await grant(await org(), 'active', '2027-01-10');
    let first = true;
    const result = await run(at('2027-01-11'), {
      beforeUpdate: async () => {
        if (first) {
          first = false;
          throw new Error('boom');
        }
      },
      onError: () => undefined,
    });
    expect(result).toMatchObject({ changed: 1, failed: 1 });
    expect((await Promise.all([status(a.id), status(b.id)])).sort()).toEqual([
      'active',
      'past_due',
    ]);
  });
});

describe('schedule', () => {
  it('waits until 00:05 of the next Kyiv day', () => {
    const now = Date.parse('2027-01-10T10:00:00Z'); // 12:00 in Kyiv
    expect(msUntilNextRun(now)).toBe(12 * 3_600_000 + 5 * 60_000);
    const justAfter = Date.parse('2027-01-09T22:05:00Z'); // 00:05 sharp: next day
    expect(msUntilNextRun(justAfter)).toBe(24 * 3_600_000);
    const summer = Date.parse('2027-03-27T21:00:00Z'); // 23:00 Kyiv before the clock change
    expect(msUntilNextRun(summer)).toBe(65 * 60_000);
  });
});
