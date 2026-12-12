// СА-1: what the dashboard of the superadmin shows. `db` is the unscoped client on purpose (the
// platform sees every client). Every figure is counted by the database: no row per client is read
// into memory, and the only lists are cut to a fixed size. Each block is read on its own, so one
// failing block leaves the rest of the page intact.
import { SCREEN_LIMITS } from '@medtablo/shared';
import type { PrismaClient } from '../../db.js';
import { FLUSH_INTERVAL_MS } from '../../screens/liveness.js';
import { endOfKyivDay, kyivDay } from '../clients/dates.js';
import { journalWhere } from '../journal/service.js';

/** Same window as the global screens list, so the numbers match what a link there shows. */
const ONLINE_MS = FLUSH_INTERVAL_MS + SCREEN_LIMITS.onlineWindowMs;

export const EXPIRING_LIST_LIMIT = 20;
export const EVENTS_LIMIT = 10;
const DAY_MS = 86_400_000;

export const ACCESS_STATUSES = ['trial', 'active', 'past_due', 'suspended', 'closed'] as const;
type AccessStatus = (typeof ACCESS_STATUSES)[number];

const addDays = (day: string, n: number): string =>
  new Date(Date.parse(`${day}T00:00:00.000Z`) + n * DAY_MS).toISOString().slice(0, 10);
const daysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) / DAY_MS);

/** Clients (not accesses) by status: a client with two products counts once in each status. */
export async function clientsBlock(db: PrismaClient) {
  const [rows, total, withAccess] = await Promise.all([
    db.$queryRaw<Array<{ status: AccessStatus; n: bigint }>>`
      SELECT e."status"::text AS status, COUNT(DISTINCT e."organizationId") AS n
      FROM "Entitlement" e
      JOIN "Organization" o ON o."id" = e."organizationId" AND o."deletedAt" IS NULL
      GROUP BY e."status"`,
    db.organization.count({ where: { deletedAt: null } }),
    db.organization.count({ where: { deletedAt: null, entitlements: { some: {} } } }),
  ]);
  const byStatus = Object.fromEntries(ACCESS_STATUSES.map((s) => [s, 0])) as Record<
    AccessStatus,
    number
  >;
  for (const r of rows) byStatus[r.status] = Number(r.n);
  return { total, withoutAccess: total - withAccess, byStatus };
}

/** Open accesses with an end date in the next 30 Kyiv days (the end day included). */
export async function expiringBlock(db: PrismaClient, now: number) {
  const today = kyivDay(now);
  const open = {
    status: { in: ['trial', 'active'] as AccessStatus[] },
    organization: { deletedAt: null },
  };
  const range = (days: number) => ({
    ...open,
    endsAt: { gte: new Date(now), lte: endOfKyivDay(addDays(today, days)) },
  });
  const [within7, within30, rows] = await Promise.all([
    db.entitlement.count({ where: range(7) }),
    db.entitlement.count({ where: range(30) }),
    db.entitlement.findMany({
      where: range(30),
      orderBy: [{ endsAt: 'asc' }, { id: 'asc' }],
      take: EXPIRING_LIST_LIMIT,
      select: {
        status: true,
        endsAt: true,
        product: { select: { code: true, name: true } },
        organization: { select: { id: true, name: true } },
      },
    }),
  ]);
  return {
    within7,
    within30,
    items: rows.map((r) => {
      const endsOn = kyivDay(r.endsAt!);
      return {
        clientId: r.organization.id,
        client: r.organization.name,
        product: r.product.name,
        status: r.status,
        endsOn,
        daysLeft: daysBetween(today, endsOn),
      };
    }),
  };
}

/** Paired screens of the clients that exist; an unpaired screen is not a device yet. */
export async function screensBlock(db: PrismaClient, now: number) {
  const base = { tokenHash: { not: null }, organization: { deletedAt: null } };
  const since = new Date(now - ONLINE_MS);
  const [paired, online] = await Promise.all([
    db.screen.count({ where: base }),
    db.screen.count({ where: { ...base, lastSeenAt: { gte: since } } }),
  ]);
  return { paired, online, offline: Math.max(0, paired - online) };
}

/** The owner's view of the journal: who, what, where, why; never the values, ip or user ids. */
export async function eventsBlock(db: PrismaClient) {
  const rows = await db.auditLog.findMany({
    where: await journalWhere(db, {}),
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: EVENTS_LIMIT,
    select: {
      id: true,
      createdAt: true,
      actor: true,
      actorType: true,
      action: true,
      reason: true,
      organization: { select: { id: true, name: true } },
    },
  });
  return {
    items: rows.map(({ createdAt, organization, ...r }) => ({
      ...r,
      at: createdAt,
      client: organization,
    })),
  };
}
