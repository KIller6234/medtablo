// UNSCOPED queries. These are the only ones issued before the organizationId is known (session by
// token hash, screen by token hash, user by login at sign-in), the global housekeeping delete, and
// the failed-attempt slot reservation, which is keyed by a user id already resolved here. They use the plain client on
// purpose; every other query must go through forOrganization(db, organizationId). Do not add
// anything else here.
import type { PrismaClient } from '../db.js';

const USER_FIELDS = {
  id: true,
  organizationId: true,
  login: true,
  name: true,
  role: true,
  passwordHash: true,
  failedAttempts: true,
  lockedUntil: true,
  organization: { select: { deletedAt: true } },
} as const;

export function unscopedAuthRepo(db: PrismaClient) {
  return {
    /** `login` is globally unique (see ARCHITECTURE.md), so this is at most one row. */
    findUserByLogin(login: string) {
      return db.user.findUnique({ where: { login }, select: USER_FIELDS });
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
          user: {
            select: { id: true, organizationId: true, login: true, name: true, role: true },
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
          name: true,
          organization: { select: { deletedAt: true } },
        },
      });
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
    deleteExpiredSessions(now: Date) {
      return db.session.deleteMany({ where: { expiresAt: { lt: now } } });
    },
  };
}
