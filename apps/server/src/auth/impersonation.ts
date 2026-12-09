// Support sessions (ADR 0019): the ticket exchange and the end of a session. This is the second
// reviewed place (next to unscoped.ts) that uses the plain client: a ticket is consumed before any
// organization is known, and every query below names the organization it is about.
import { randomBytes } from 'node:crypto';
import type { Prisma } from '../generated/prisma/client.js';
import type { PrismaClient } from '../db.js';
import { AppError } from '../http-errors.js';
import { writePlatformAudit } from '../platform/audit.js';
import { mayImpersonate } from '../platform/roles.js';
import { SUPPORT_ACTOR, SUPPORT_SESSION_TTL_MS } from './impersonation-policy.js';
import { hashToken } from './token.js';

/** How a support session ended; written into the platform journal row. */
export type EndedBy = 'expired' | 'staff' | 'revoked';

const END_REASON: Record<EndedBy, string> = {
  expired: 'Сесію підтримки завершено: минуло 30 хвилин',
  staff: 'Співробітник підтримки завершив сесію',
  revoked: 'Сесію підтримки завершено: доступ співробітника скасовано',
};

export interface SupportSessionRef {
  id: string;
  organizationId: string;
  impersonatedBy: string;
}

export const invalidTicket = () =>
  new AppError(401, 'invalid_ticket', 'Посилання недійсне або застаріло, створіть нове');

/**
 * The one row of a support visit that the clinic itself can read (A1-6): a `system` row with the
 * fixed actor name, no staff e-mail, no address, no reason. The platform row stays the full record.
 */
async function writeClinicVisibleRow(
  tx: Prisma.TransactionClient,
  organizationId: string,
  action: 'support.session_start' | 'support.session_end',
  sessionId: string,
): Promise<void> {
  await tx.auditLog.create({
    data: {
      actorType: 'system',
      actor: SUPPORT_ACTOR,
      organizationId,
      action,
      entity: 'session',
      entityId: sessionId,
    },
  });
}

type StaffRef = { id: string; email: string };

/**
 * Removes the session and writes `impersonation.end` in one transaction. Only the call that really
 * removed the row writes: parallel requests after the expiry produce one journal row, not many.
 */
export async function endSupportSession(
  tx: Prisma.TransactionClient,
  session: SupportSessionRef,
  staff: StaffRef,
  endedBy: EndedBy,
  ip: string | null,
): Promise<boolean> {
  const { count } = await tx.session.deleteMany({ where: { id: session.id } });
  if (count === 0) return false;
  await writePlatformAudit(tx, {
    actor: staff,
    ip,
    action: 'impersonation.end',
    entity: 'session',
    entityId: session.id,
    organizationId: session.organizationId,
    impersonatedBy: session.impersonatedBy,
    after: { endedBy },
    reason: END_REASON[endedBy],
  });
  await writeClinicVisibleRow(tx, session.organizationId, 'support.session_end', session.id);
  return true;
}

/** The same, for a session found by id outside a transaction (expiry, the end button, sweeping). */
export async function endSupportSessionNow(
  db: PrismaClient,
  session: SupportSessionRef,
  endedBy: EndedBy,
  ip: string | null,
): Promise<boolean> {
  const staff = await db.platformUser.findUnique({
    where: { id: session.impersonatedBy },
    select: { id: true, email: true },
  });
  return db.$transaction((tx) =>
    endSupportSession(
      tx,
      session,
      staff ?? { id: session.impersonatedBy, email: 'unknown' },
      endedBy,
      ip,
    ),
  );
}

/**
 * Ends the support sessions that match `where` (the owner's password or role changed, the owner was
 * replaced): one `impersonation.end` row each, reason `revoked`. Bulk deletes of a user's sessions
 * must leave support sessions out (`impersonatedBy: null`) and call this for them.
 */
export async function endSupportSessionsWhere(
  tx: Prisma.TransactionClient,
  where: Prisma.SessionWhereInput,
  ip: string | null,
): Promise<number> {
  const open = await tx.session.findMany({
    where: { AND: [where, { impersonatedBy: { not: null } }] },
    select: { id: true, organizationId: true, impersonatedBy: true },
  });
  let ended = 0;
  for (const { impersonatedBy, ...rest } of open) {
    if (!impersonatedBy) continue;
    const staff = await tx.platformUser.findUnique({
      where: { id: impersonatedBy },
      select: { id: true, email: true },
    });
    const done = await endSupportSession(
      tx,
      { ...rest, impersonatedBy },
      staff ?? { id: impersonatedBy, email: 'unknown' },
      'revoked',
      ip,
    );
    if (done) ended += 1;
  }
  return ended;
}

/** Every open support session of a staff member, and their pending tickets (permission taken away). */
export async function revokeSupportAccess(
  tx: Prisma.TransactionClient,
  staff: StaffRef,
  ip: string | null,
): Promise<void> {
  await tx.impersonationTicket.deleteMany({ where: { platformUserId: staff.id } });
  const open = await tx.session.findMany({
    where: { impersonatedBy: staff.id },
    select: { id: true, organizationId: true, impersonatedBy: true },
  });
  for (const session of open) {
    await endSupportSession(tx, { ...session, impersonatedBy: staff.id }, staff, 'revoked', ip);
  }
}

export interface ExchangeResult {
  token: string;
  expiresAt: Date;
}

/**
 * Consumes a ticket and opens the support session of the clinic's owner. The ticket is spent by one
 * conditional UPDATE (`usedAt IS NULL AND expiresAt > now`), so of any number of parallel calls
 * exactly one wins. A spent ticket stays spent even when the checks that follow refuse it. Every
 * refusal is the same 401.
 */
export async function exchangeTicket(
  db: PrismaClient,
  clock: () => number,
  ticket: string,
  ip: string,
): Promise<ExchangeResult> {
  const nowMs = clock();
  const now = new Date(nowMs);
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(nowMs + SUPPORT_SESSION_TTL_MS);
  const opened = await db.$transaction(async (tx) => {
    const row = await tx.impersonationTicket.findUnique({
      where: { tokenHash: hashToken(ticket) },
    });
    if (!row) return false;
    const spent = await tx.impersonationTicket.updateMany({
      where: { id: row.id, usedAt: null, expiresAt: { gt: now } },
      data: { usedAt: now },
    });
    if (spent.count === 0) return false;
    const staff = await tx.platformUser.findUnique({ where: { id: row.platformUserId } });
    if (!staff || staff.disabledAt || !mayImpersonate(staff)) return false;
    const org = await tx.organization.findFirst({
      where: { id: row.organizationId, deletedAt: null },
      select: { id: true },
    });
    const owner = org
      ? await tx.user.findFirst({
          where: { organizationId: org.id, role: 'owner' },
          select: { id: true },
        })
      : null;
    if (!org || !owner) return false;
    const session = await tx.session.create({
      data: {
        organizationId: org.id,
        userId: owner.id,
        tokenHash: hashToken(token),
        expiresAt,
        impersonatedBy: staff.id,
      },
      select: { id: true },
    });
    await writePlatformAudit(tx, {
      actor: { id: staff.id, email: staff.email },
      ip,
      action: 'impersonation.start',
      entity: 'session',
      entityId: session.id,
      organizationId: org.id,
      impersonatedBy: staff.id,
      after: { ticketId: row.id, expiresAt },
      reason: 'Вхід у кабінет клієнта за одноразовим посиланням',
    });
    await writeClinicVisibleRow(tx, org.id, 'support.session_start', session.id);
    return true;
  });
  if (!opened) throw invalidTicket();
  return { token, expiresAt };
}
