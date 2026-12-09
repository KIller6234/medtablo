// Extra checks of the daily status job: empty set, cap boundary, kinds, returning clients, DST.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createPrisma, type PrismaClient } from '../db.js';
import { endOfKyivDay, startOfKyivDay } from '../platform/clients/dates.js';
import { msUntilNextRun, runAccessStatusJob } from './access-status.js';

let db: PrismaClient;
const orgs: string[] = [];
const at = (day: string, extra = 0) => endOfKyivDay(day).getTime() + 1 + extra;

async function org() {
  const id = (await db.organization.create({ data: { name: 'job extra' } })).id;
  orgs.push(id);
  return id;
}
async function grant(
  organizationId: string,
  status: 'trial' | 'active' | 'past_due' | 'suspended' | 'closed',
  endsOn: string | null,
  kind: 'subscription' | 'no_subscription' = 'subscription',
  startsOn = '2026-01-01',
) {
  return db.entitlement.create({
    data: {
      organizationId,
      productCode: 'medical',
      limits: { screens: 1, branches: 1, users: 1 },
      startsAt: startOfKyivDay(startsOn),
      endsAt: endsOn === null ? null : endOfKyivDay(endsOn),
      kind,
      status,
      createdBy: 'system',
    },
  });
}
const run = (now: number, extra: Partial<Parameters<typeof runAccessStatusJob>[0]> = {}) =>
  runAccessStatusJob({
    db,
    clock: () => now,
    graceDays: 7,
    autoCloseAfterDays: null,
    organizationIds: orgs,
    ...extra,
  });
const status = async (id: string) =>
  (await db.entitlement.findUniqueOrThrow({ where: { id } })).status;
const clean = async () => {
  await db.entitlement.deleteMany({ where: { organizationId: { in: orgs } } });
  await db.auditLog.deleteMany({ where: { organizationId: { in: orgs } } });
};

beforeAll(async () => {
  db = createPrisma();
  await db.$queryRaw`select 1`;
}, 600_000);
beforeEach(clean);
afterAll(async () => {
  await clean();
  await db.organization.deleteMany({ where: { id: { in: orgs } } });
  await db.$disconnect();
});

describe('empty and limited sets', () => {
  it('zero clients: nothing changes, nothing fails', async () => {
    expect(await run(at('2030-01-01'), { organizationIds: [] })).toEqual({
      changed: 0,
      skipped: 0,
      failed: 0,
      more: false,
    });
  });

  it('organizationIds limits the pass: a lapsed neighbour outside the list is untouched', async () => {
    const mine = await org();
    const other = await org();
    const a = await grant(mine, 'active', '2027-01-10');
    const b = await grant(other, 'active', '2027-01-10');
    await run(at('2027-01-11'), { organizationIds: [mine] });
    expect([await status(a.id), await status(b.id)]).toEqual(['past_due', 'active']);
  });

  it('cap equal to the number of due rows: all moved and no "more"', async () => {
    for (let i = 0; i < 3; i += 1) await grant(await org(), 'active', '2027-01-10');
    expect(await run(at('2027-01-11'), { maxPerRun: 3, batchSize: 2 })).toMatchObject({
      changed: 3,
      more: false,
    });
  });

  it('cap 0 moves nothing and reports more', async () => {
    const e = await grant(await org(), 'active', '2027-01-10');
    expect(await run(at('2027-01-11'), { maxPerRun: 0 })).toMatchObject({ changed: 0, more: true });
    expect(await status(e.id)).toBe('active');
  });

  it('more rows than one page (batch 1): all of them are visited once', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 4; i += 1) ids.push((await grant(await org(), 'trial', '2027-01-10')).id);
    const r = await run(at('2027-01-11'), { batchSize: 1 });
    expect(r).toMatchObject({ changed: 4, failed: 0 });
    expect(await Promise.all(ids.map(status))).toEqual(Array(4).fill('past_due'));
  });
});

describe('what is not a subscription lapse', () => {
  it('a no-subscription row with an end date cannot exist (database check)', async () => {
    await expect(grant(await org(), 'active', '2027-01-10', 'no_subscription')).rejects.toThrow(
      /Entitlement_kind_end_check/,
    );
  });

  it('suspended is left alone by default, even years later', async () => {
    const e = await grant(await org(), 'suspended', '2027-01-10');
    await run(at('2035-01-01'));
    expect(await status(e.id)).toBe('suspended');
  });

  it('past_due goes straight to closed when closing is configured and overdue', async () => {
    const e = await grant(await org(), 'past_due', '2027-01-10');
    await run(at('2027-03-01'), { autoCloseAfterDays: 30 });
    expect(await status(e.id)).toBe('closed');
  });
});

describe('closed, then a new access', () => {
  it('the closed row stays closed while the new row follows its own schedule', async () => {
    const o = await org();
    const old = await grant(o, 'closed', '2026-06-01');
    const fresh = await grant(o, 'active', '2027-01-10', 'subscription', '2026-12-01');
    await run(at('2027-01-11'));
    expect([await status(old.id), await status(fresh.id)]).toEqual(['closed', 'past_due']);
    expect(await db.auditLog.count({ where: { organizationId: o, entityId: old.id } })).toBe(0);
  });
});

describe('journal per move', () => {
  it('a client down for weeks gets exactly one journal row (active -> suspended)', async () => {
    const o = await org();
    await grant(o, 'active', '2027-01-10');
    await run(at('2027-03-01'));
    const rows = await db.auditLog.findMany({ where: { organizationId: o } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      before: { status: 'active' },
      after: { status: 'suspended' },
    });
  });

  it('the grace across the autumn clock change: suspends only after the 25-hour day', async () => {
    const e = await grant(await org(), 'past_due', '2026-10-24');
    await run(at('2026-10-25', -1), { graceDays: 1 });
    expect(await status(e.id)).toBe('past_due');
    await run(at('2026-10-25'), { graceDays: 1 });
    expect(await status(e.id)).toBe('suspended');
  });
});

describe('the schedule of the next run around clock changes', () => {
  it('autumn: 00:05 Kyiv on the 25-hour day is 25 hours after the previous one', () => {
    const justAfter = Date.parse('2026-10-24T21:05:00Z'); // 00:05 EEST on 2026-10-25
    expect(msUntilNextRun(justAfter)).toBe(25 * 3_600_000);
  });

  it('spring: the next run after 00:05 on 2027-03-28 is 23 hours later', () => {
    const justAfter = Date.parse('2027-03-27T22:05:00Z'); // 00:05 EET on 2027-03-28
    expect(msUntilNextRun(justAfter)).toBe(23 * 3_600_000);
  });

  it('is always positive and at most a day plus an hour', () => {
    for (const t of ['2026-10-24T20:59:59Z', '2027-03-27T21:59:59Z', '2027-06-01T00:00:00Z']) {
      const ms = msUntilNextRun(Date.parse(t));
      expect(ms).toBeGreaterThan(0);
      expect(ms).toBeLessThanOrEqual(25 * 3_600_000);
    }
  });
});
