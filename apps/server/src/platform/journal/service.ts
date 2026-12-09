// The platform journal (СА-13), read only: what platform staff and partners did, and what was done
// in support sessions. The clinic's own work is not here, whatever the filters say.
import type { PrismaClient } from '../../db.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { nextDay, startOfKyivDay } from '../clients/dates.js';
import type { JournalFilters, JournalQuery } from './schemas.js';

const SCOPE: Prisma.AuditLogWhereInput = {
  OR: [{ actorType: { in: ['platform', 'partner'] } }, { impersonatedBy: { not: null } }],
};

/** LIKE wildcards typed by the operator are plain text. */
const contains = (value: string) => ({
  contains: value.replace(/[\\%_]/g, '\\$&'),
  mode: 'insensitive' as const,
});

async function actorFilter(db: PrismaClient, actor: string): Promise<Prisma.AuditLogWhereInput> {
  const staff = await db.platformUser.findMany({
    where: { email: contains(actor) },
    select: { id: true },
  });
  return {
    OR: [{ actor: contains(actor) }, { impersonatedBy: { in: staff.map((u) => u.id) } }],
  };
}

/** The one place that decides which rows the owner may see, for the list and the export alike. */
export async function journalWhere(
  db: PrismaClient,
  q: JournalFilters,
): Promise<Prisma.AuditLogWhereInput> {
  const and: Prisma.AuditLogWhereInput[] = [SCOPE];
  if (q.from) and.push({ createdAt: { gte: startOfKyivDay(q.from) } });
  if (q.to) and.push({ createdAt: { lt: startOfKyivDay(nextDay(q.to)) } });
  if (q.actor) and.push(await actorFilter(db, q.actor));
  if (q.action) and.push({ action: q.action });
  if (q.client) and.push({ organizationId: q.client });
  if (q.actorType) and.push({ actorType: q.actorType });
  return { AND: and };
}

/** Only these columns leave the server: no ip, no user id, no session data. */
export const JOURNAL_SELECT = {
  id: true,
  createdAt: true,
  actor: true,
  actorType: true,
  impersonatedBy: true,
  action: true,
  organization: { select: { id: true, name: true } },
  reason: true,
  before: true,
  after: true,
  details: true,
} satisfies Prisma.AuditLogSelect;

type Row = Prisma.AuditLogGetPayload<{ select: typeof JOURNAL_SELECT }>;

/** Rows in the shape of the API; the support user is shown by email. */
export async function toJournalItems(db: PrismaClient, rows: Row[]) {
  const ids = [...new Set(rows.flatMap((r) => (r.impersonatedBy ? [r.impersonatedBy] : [])))];
  const staff = await db.platformUser.findMany({
    where: { id: { in: ids } },
    select: { id: true, email: true },
  });
  const email = new Map(staff.map((u) => [u.id, u.email]));
  return rows.map(({ createdAt, organization, impersonatedBy, ...r }) => ({
    ...r,
    at: createdAt,
    client: organization,
    // The id stays when the account is gone: the row must still say it was a support session.
    impersonatedBy: impersonatedBy ? (email.get(impersonatedBy) ?? impersonatedBy) : null,
  }));
}

export async function listJournal(db: PrismaClient, q: JournalQuery) {
  const where = await journalWhere(db, q);
  const [total, rows] = await Promise.all([
    db.auditLog.count({ where }),
    db.auditLog.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (q.page - 1) * q.pageSize,
      take: q.pageSize,
      select: JOURNAL_SELECT,
    }),
  ]);
  return { total, page: q.page, pageSize: q.pageSize, items: await toJournalItems(db, rows) };
}

/** What the filters offer: the actions that occur in the journal and every client. */
export async function journalOptions(db: PrismaClient) {
  const [actions, clients] = await Promise.all([
    db.auditLog.groupBy({ by: ['action'], where: SCOPE, orderBy: { action: 'asc' } }),
    db.organization.findMany({
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      select: { id: true, name: true },
    }),
  ]);
  return { actions: actions.map((a) => a.action), clients };
}
