// UNSCOPED queries. These are the only ones issued before the organizationId is known (session by
// token hash, screen by token hash, user by login at sign-in), the global housekeeping delete, and
// the failed-attempt slot reservation, which is keyed by a user id already resolved here, and the
// lookup of the organization behind the address of a branded sign-in page, and the lookups of the
// staff member behind a support session (impersonation.ts is the other reviewed unscoped file: its
// ticket is consumed before any organization is known), and the lookups of the public invitation
// and password reset routes (a token by its hash, the accounts behind a login or an e-mail), which
// also run before the organization is known. They use the plain client on purpose; every other query must go through forOrganization(db, organizationId). Do not add
// anything else here.
import { clinicWhere } from '../appearance/branding.js';
import type { PrismaClient } from '../db.js';

const USER_FIELDS = {
  id: true,
  organizationId: true,
  login: true,
  name: true,
  email: true,
  role: true,
  branchIds: true,
  passwordHash: true,
  failedAttempts: true,
  lockedUntil: true,
  organization: { select: { deletedAt: true, name: true, displayName: true } },
} as const;

export function unscopedAuthRepo(db: PrismaClient) {
  return {
    /** `login` is globally unique (see ARCHITECTURE.md), so this is at most one row. */
    findUserByLogin(login: string) {
      return db.user.findUnique({ where: { login }, select: USER_FIELDS });
    },
    /**
     * The organization behind `/organization/<uuid|slug>`; undefined for an unknown or deleted one. It is
     * here because the sign-in has no session and so no organizationId yet: the address is the only
     * thing that names the clinic, and `login` needs just its id to refuse a user of another one.
     * It selects the id only. Nothing else about an organization may be read from this file.
     */
    async findClinicId(address: string): Promise<string | undefined> {
      const where = clinicWhere(address);
      if (!where) return undefined;
      return (await db.organization.findFirst({ where, select: { id: true } }))?.id;
    },
    /**
     * Atomically takes one sign-in attempt slot for the user BEFORE the password is checked, so a
     * parallel burst cannot exceed the limit. In one transaction (the row lock serialises
     * concurrent callers): an expired lock is cleared, then the counter is incremented only while
     * the user is unlocked and below `max`. The attempt that reaches `max` sets the lock.
     * `granted: false` means the account is locked: do not check the password at all.
     */
    reserveLoginAttempt(userId: string, now: Date, max: number, lockMs: number) {
      return db.$transaction(async (tx) => {
        await tx.user.updateMany({
          where: { id: userId, lockedUntil: { lte: now } },
          data: { failedAttempts: 0, lockedUntil: null },
        });
        const taken = await tx.user.updateMany({
          where: { id: userId, lockedUntil: null, failedAttempts: { lt: max } },
          data: { failedAttempts: { increment: 1 } },
        });
        if (taken.count === 0) return { granted: false as const };
        const row = await tx.user.findUniqueOrThrow({
          where: { id: userId },
          select: { failedAttempts: true },
        });
        if (row.failedAttempts < max) return { granted: true as const, lockedUntil: null };
        const lockedUntil = new Date(now.getTime() + lockMs);
        await tx.user.update({ where: { id: userId }, data: { lockedUntil } });
        return { granted: true as const, lockedUntil };
      });
    },
    findSessionByTokenHash(tokenHash: string) {
      return db.session.findUnique({
        where: { tokenHash },
        select: {
          id: true,
          organizationId: true,
          expiresAt: true,
          impersonatedBy: true,
          user: {
            select: {
              id: true,
              organizationId: true,
              login: true,
              name: true,
              role: true,
              branchIds: true,
            },
          },
          organization: { select: { deletedAt: true } },
        },
      });
    },
    /** Device authentication (task 2.5): the screen token is the only thing a player has. */
    findScreenByTokenHash(tokenHash: string) {
      return db.screen.findUnique({
        where: { tokenHash },
        select: {
          id: true,
          organizationId: true,
          floorId: true,
          template: true,
          eduGroupId: true,
          eduAllBranches: true,
          sportVenueId: true,
          cultureVenueId: true,
          transportStopId: true,
          name: true,
          organization: { select: { deletedAt: true } },
        },
      });
    },
    /** The branch of an education screen: read only for those (a medical board never touches branches). */
    async findScreenBranch(id: string): Promise<string | null> {
      const row = await db.screen.findUnique({ where: { id }, select: { branchId: true } });
      return row?.branchId ?? null;
    },
    /** Hashes of all paired screens of live organizations (warms `KnownTokens` at start). */
    async listScreenTokenHashes(limit: number): Promise<string[]> {
      const rows = await db.screen.findMany({
        where: { tokenHash: { not: null }, organization: { deletedAt: null } },
        select: { tokenHash: true },
        orderBy: { createdAt: 'desc' },
        take: limit,
      });
      return rows.flatMap((r) => (r.tokenHash ? [r.tokenHash] : []));
    },
    /** The staff member behind a support session; undefined once the account is gone. */
    findSupporter(id: string) {
      return db.platformUser.findUnique({
        where: { id },
        select: { id: true, email: true, role: true, canImpersonate: true, disabledAt: true },
      });
    },
    /** Support sessions past their end: their end is journalled before they are removed. */
    findExpiredSupportSessions(now: Date) {
      return db.session.findMany({
        where: { impersonatedBy: { not: null }, expiresAt: { lte: now } },
        select: { id: true, organizationId: true, impersonatedBy: true },
      });
    },
    /** The invitation behind a link; every state is returned, the caller decides what is valid. */
    findInvitationByTokenHash(tokenHash: string) {
      return db.invitation.findUnique({
        where: { tokenHash },
        select: {
          id: true,
          organizationId: true,
          email: true,
          role: true,
          branchIds: true,
          expiresAt: true,
          usedAt: true,
          revokedAt: true,
          invitedByUserId: true,
          organization: { select: { deletedAt: true } },
        },
      });
    },
    findResetTokenByTokenHash(tokenHash: string) {
      return db.passwordResetToken.findUnique({
        where: { tokenHash },
        select: {
          id: true,
          organizationId: true,
          userId: true,
          expiresAt: true,
          usedAt: true,
          user: { select: { login: true } },
          organization: { select: { deletedAt: true } },
        },
      });
    },
    /** The account behind a confirmation link (ADR 0028); the caller decides what is valid. */
    findUserByVerifyTokenHash(tokenHash: string) {
      return db.user.findUnique({
        where: { emailVerifyTokenHash: tokenHash },
        select: {
          id: true,
          organizationId: true,
          login: true,
          emailVerifyExpiresAt: true,
          organization: { select: { deletedAt: true } },
        },
      });
    },
    /** Accounts that registered this address; a few at most are written to. */
    findUsersByEmail(email: string, take: number) {
      return db.user.findMany({
        where: { email, organization: { deletedAt: null } },
        select: {
          id: true,
          organizationId: true,
          login: true,
          email: true,
          organization: { select: { name: true, displayName: true } },
        },
        orderBy: { id: 'asc' },
        take,
      });
    },
    /** Spent and lapsed one-time rows, kept a day or a month for the journal's sake, then removed. */
    async deleteStaleTokens(now: Date) {
      const day = new Date(now.getTime() - 86_400_000);
      const month = new Date(now.getTime() - 30 * 86_400_000);
      await db.passwordResetToken.deleteMany({
        where: { OR: [{ expiresAt: { lt: day } }, { usedAt: { lt: day } }] },
      });
      await db.user.updateMany({
        where: { emailVerifyExpiresAt: { lt: day } },
        data: { emailVerifyTokenHash: null, emailVerifyExpiresAt: null },
      });
      await db.invitation.deleteMany({
        where: {
          OR: [
            { expiresAt: { lt: month } },
            { usedAt: { lt: month } },
            { revokedAt: { lt: month } },
          ],
        },
      });
    },
    /** Support sessions are not here: they end through impersonation.ts (journalled). */
    deleteExpiredSessions(now: Date) {
      return db.session.deleteMany({ where: { expiresAt: { lt: now }, impersonatedBy: null } });
    },
  };
}
