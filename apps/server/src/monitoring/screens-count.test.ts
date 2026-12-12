// Which screens the monitoring counts (P1.15 review): only clients whose boards are meant to be on.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createPrisma, type PrismaClient } from '../db.js';
import { createNotificationCenter, OffNotifier } from '../notify/index.js';
import { createMonitoring } from './monitor.js';

const NOW = Date.UTC(2026, 11, 9, 12, 0, 0);
let db: PrismaClient;
const orgs: string[] = [];

async function client(
  o: { deleted?: boolean; statuses?: ('trial' | 'active' | 'past_due' | 'suspended' | 'closed')[] },
  screens: { online: number; offline: number },
) {
  const org = await db.organization.create({
    data: { name: 'count clinic', ...(o.deleted ? { deletedAt: new Date(NOW) } : {}) },
  });
  orgs.push(org.id);
  // One open row per product at most (partial unique index): a closed row is history.
  for (const [i, status] of (o.statuses ?? []).entries()) {
    await db.entitlement.create({
      data: {
        organizationId: org.id,
        productCode: 'medical',
        limits: { screens: 9, branches: 1, users: 1 },
        startsAt: new Date(NOW - 400 * 86_400_000),
        endsAt: new Date(NOW + (i + 1) * 86_400_000),
        kind: 'subscription',
        status,
        createdBy: 'system',
      },
    });
  }
  const make = (n: number, seen: number) =>
    Promise.all(
      Array.from({ length: n }, () =>
        db.screen.create({
          data: {
            organizationId: org.id,
            name: 's',
            tokenHash: randomUUID(),
            lastSeenAt: new Date(seen),
          },
        }),
      ),
    );
  await make(screens.online, NOW - 10_000);
  await make(screens.offline, NOW - 3_600_000);
}

beforeAll(async () => {
  db = createPrisma();
  await db.$queryRaw`select 1`;
}, 600_000);
afterAll(async () => {
  await db.screen.deleteMany({ where: { organizationId: { in: orgs } } });
  await db.entitlement.deleteMany({ where: { organizationId: { in: orgs } } });
  await db.organization.deleteMany({ where: { id: { in: orgs } } });
  await db.$disconnect();
});

describe('screens counted by the monitoring', () => {
  it('skips suspended, closed and deleted clients; counts active, past_due, trial and no record', async () => {
    await client({}, { online: 2, offline: 0 }); // no access record: as before
    await client({ statuses: ['active'] }, { online: 0, offline: 1 });
    await client({ statuses: ['past_due'] }, { online: 1, offline: 0 });
    await client({ statuses: ['trial'] }, { online: 1, offline: 0 });
    await client({ statuses: ['closed', 'active'] }, { online: 0, offline: 1 }); // returned client
    await client({ statuses: ['suspended'] }, { online: 0, offline: 7 });
    await client({ statuses: ['closed'] }, { online: 0, offline: 7 });
    await client({ deleted: true }, { online: 0, offline: 7 });

    // The shared test database may hold other rows: look at ours only.
    const scoped = {
      screen: {
        count: (a: { where: object }) =>
          db.screen.count({ where: { AND: [a.where, { organizationId: { in: orgs } }] } }),
      },
    };
    const monitoring = createMonitoring({
      db: scoped as never,
      checkDb: async () => {},
      dbTimeoutMs: 100,
      accessJob: () => ({ enabled: true, lastRunAt: null, lastSuccessAt: null, stale: false }),
      alerts: () => ({ status: 'ok', hasData: true }) as never,
      center: createNotificationCenter({
        notifier: new OffNotifier(),
        log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        clock: () => NOW,
        dedupMs: 1000,
      }),
      clock: () => NOW,
      log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });
    const s = await monitoring.snapshot();
    expect(s.screens).toEqual({ paired: 6, online: 4, offline: 2 });
  });
});
