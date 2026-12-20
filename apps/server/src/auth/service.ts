import { randomBytes } from 'node:crypto';
import type { Role } from '@medtablo/shared';
import { AppError } from '../http-errors.js';
import type { PrismaClient } from '../db.js';
import { forOrganization, NOOP_HOOKS } from '../tenant.js';
import { mayImpersonate } from '../platform/roles.js';
import {
  endSupportSessionNow,
  endSupportSessionsWhere,
  exchangeTicket,
  type EndedBy,
} from './impersonation.js';
import { hashPassword, verifyAgainstDummy, verifyPassword } from './passwords.js';
import { hashToken } from './token.js';
import { unscopedAuthRepo } from './unscoped.js';

export type { Role };

export interface AuthUser {
  id: string;
  organizationId: string;
  login: string;
  name: string;
  role: Role;
  /** КК-6: branches the account is limited to (editor/viewer); empty = every branch. */
  branchIds: string[];
}

/**
 * Extension point for the audit log (task 1.5): called after every auth outcome.
 * Never contains passwords, hashes or tokens.
 */
export type AuthEvent =
  | { type: 'login_success'; user: AuthUser; ip: string }
  | { type: 'login_failed'; login: string; organizationId?: string; ip: string }
  | { type: 'login_locked'; login: string; organizationId?: string; ip: string }
  | { type: 'logout'; user: AuthUser; ip: string }
  /** A wrong current password on the own password change; `locked` = this attempt set the lock. */
  | {
      type: 'password_change_failed';
      user: AuthUser;
      locked: boolean;
      ip: string;
      /** What the password was asked for; default is the password change itself. */
      purpose?: 'email';
    };

export interface AuthOptions {
  /** Session lifetime; sliding (renewed when less than half is left). Default 12 h. */
  sessionTtlMs?: number;
  /** Failed attempts before lockout (default 5). */
  maxFailedAttempts?: number;
  /** Lockout duration (default 5 min). */
  lockMs?: number;
  /** Minimum duration of a refused sign-in on a clinic page (default 500 ms). */
  clinicMinFailureMs?: number;
  /** Login endpoint limit per IP (default 10 per minute). */
  loginRateLimit?: { max: number; timeWindowMs: number };
  /** Password reset requests per IP (default 5 per minute); the public accept and confirm use the login limit. */
  resetRateLimit?: { max: number; timeWindowMs: number };
  /** Limit for every /api/auth/* route per IP (default 60 per minute). */
  authRateLimit?: { max: number; timeWindowMs: number };
  /**
   * Clock of the support sessions (ticket life, 30-minute session); default `Date.now`. Ordinary
   * sessions keep using the system time.
   */
  clock?: () => number;
  /** Purge expired sessions at startup (default true; off when the app runs without a database). */
  purgeOnStart?: boolean;
  onEvent?: (event: AuthEvent) => void | Promise<void>;
}

const DEFAULTS = {
  sessionTtlMs: 12 * 60 * 60 * 1000,
  maxFailedAttempts: 5,
  lockMs: 5 * 60 * 1000,
};
const PHANTOM_MAX_ENTRIES = 10_000;

export { hashToken };

const invalidCredentials = () =>
  new AppError(401, 'invalid_credentials', 'Невірний логін або пароль');
const locked = () =>
  new AppError(423, 'account_locked', 'Забагато невдалих спроб входу. Спробуйте пізніше.');

/** The staff member behind a support session, as the cabinet may show it to that very person. */
export interface SupportInfo {
  /** PlatformUser id. Never leaves the server. */
  byId: string;
  /** E-mail of the staff member. */
  by: string;
  expiresAt: Date;
}

export type AuthService = ReturnType<typeof createAuthService>;

export function createAuthService(db: PrismaClient, opts: AuthOptions = {}) {
  const ttlMs = opts.sessionTtlMs ?? DEFAULTS.sessionTtlMs;
  const maxFailed = opts.maxFailedAttempts ?? DEFAULTS.maxFailedAttempts;
  const lockMs = opts.lockMs ?? DEFAULTS.lockMs;
  const repo = unscopedAuthRepo(db);
  const supportClock = opts.clock ?? (() => Date.now());
  const emit = async (e: AuthEvent) => {
    await opts.onEvent?.(e);
  };

  // Failure counters for logins that do not exist: they get the same lockout (and the same 423)
  // as real accounts, so the lock message cannot be used to tell whether a login exists.
  // In process memory: fine for a single VPS (see docs/SECURITY.md). The check and the count are one
  // synchronous step, so a parallel burst cannot overshoot the limit.
  const phantom = new Map<string, { count: number; until?: number }>();
  /** Takes an attempt slot; returns true when the login is (now) locked. */
  const phantomAttempt = (login: string, now: number): boolean => {
    let e = phantom.get(login);
    if (e?.until !== undefined && e.until > now) return true;
    if (!e || e.until !== undefined) e = { count: 0 };
    e.count += 1;
    if (e.count >= maxFailed) e.until = now + lockMs;
    phantom.delete(login);
    phantom.set(login, e);
    if (phantom.size > PHANTOM_MAX_ENTRIES) {
      phantom.delete(phantom.keys().next().value as string);
    }
    return e.until !== undefined;
  };

  return {
    ttlMs,
    maxAgeSec: Math.floor(ttlMs / 1000),

    /**
     * Returns the raw session token (goes into the cookie only) and the user. With `clinic` (the
     * branded page) only a user of that organization signs in; anyone else is treated exactly like
     * a login that does not exist.
     */
    async login(login: string, password: string, ip: string, clinic?: string) {
      const now = new Date();
      const nowMs = now.getTime();
      const found = await repo.findUserByLogin(login);
      const home = clinic === undefined ? undefined : await repo.findClinicId(clinic);
      // The lock of the account is over in the database, so the mirrored counter is over too.
      if (found?.lockedUntil && found.lockedUntil.getTime() <= nowMs) phantom.delete(login);
      const user =
        found &&
        !found.organization.deletedAt &&
        (clinic === undefined || found.organizationId === home)
          ? found
          : undefined;

      if (!user) {
        const isLocked = phantomAttempt(login, nowMs);
        if (!isLocked) await verifyAgainstDummy(password);
        await emit({ type: isLocked ? 'login_locked' : 'login_failed', login, ip });
        throw isLocked ? locked() : invalidCredentials();
      }

      const scoped = forOrganization(db, user.organizationId, NOOP_HOOKS);
      const event = { login, organizationId: user.organizationId, ip };

      // 1. Take an attempt slot atomically BEFORE checking the password (no check-then-act race).
      const slot = await repo.reserveLoginAttempt(user.id, now, maxFailed, lockMs);
      if (!slot.granted) {
        await emit({ type: 'login_locked', ...event });
        throw locked();
      }

      const ok = await verifyPassword(user.passwordHash, password);
      if (!ok) {
        // Mirrored for the clinic pages: there this login is "unknown" everywhere but at home, and
        // its lock must come after the same number of failures as that of an unknown one.
        phantomAttempt(login, nowMs);
        // The slot is already counted; `lockedUntil` is set only when this attempt was the last one.
        if (slot.lockedUntil) {
          await emit({ type: 'login_locked', ...event });
          throw locked();
        }
        await emit({ type: 'login_failed', ...event });
        throw invalidCredentials();
      }

      // 2. Re-check after the slow hash: if parallel failures locked the account while we were
      // verifying, the lock wins (only a lock set by this very attempt may be cleared).
      // The session is created in the same transaction, and only while the hash is the one just
      // verified: a password change that runs in parallel either wins here or deletes this session.
      const token = randomBytes(32).toString('base64url');
      const created = await scoped.$transaction(async (tx) => {
        const reset = await tx.user.updateMany({
          where: {
            id: user.id,
            passwordHash: user.passwordHash,
            OR: [{ lockedUntil: null }, { lockedUntil: slot.lockedUntil }],
          },
          data: { failedAttempts: 0, lockedUntil: null },
        });
        if (reset.count === 0) return false;
        await tx.session.create({
          data: {
            organizationId: user.organizationId,
            userId: user.id,
            tokenHash: hashToken(token),
            expiresAt: new Date(nowMs + ttlMs),
          },
        });
        return true;
      });
      if (!created) {
        const current = await scoped.user.findFirst({
          where: { id: user.id },
          select: { passwordHash: true },
        });
        if (current?.passwordHash !== user.passwordHash) {
          await emit({ type: 'login_failed', ...event });
          throw invalidCredentials();
        }
        await emit({ type: 'login_locked', ...event });
        throw locked();
      }
      phantom.delete(login);
      const authUser: AuthUser = {
        id: user.id,
        organizationId: user.organizationId,
        login: user.login,
        name: user.name,
        role: user.role,
        branchIds: user.branchIds,
      };
      await emit({ type: 'login_success', user: authUser, ip });
      return { token, user: authUser };
    },

    /**
     * Resolves a cookie token to a user; `renewed` is true when the expiry was pushed forward. A
     * support session (`support` is set) is never renewed: it ends 30 minutes after it began, and
     * when the staff member lost the permission or the account.
     */
    async authenticate(token: string): Promise<
      | {
          user: AuthUser;
          sessionId: string;
          renewed: boolean;
          support: SupportInfo | null;
        }
      | undefined
    > {
      const session = await repo.findSessionByTokenHash(hashToken(token));
      if (!session) return undefined;
      if (session.impersonatedBy) {
        const ref = {
          id: session.id,
          organizationId: session.organizationId,
          impersonatedBy: session.impersonatedBy,
        };
        const staff = await repo.findSupporter(session.impersonatedBy);
        const live = !!staff && !staff.disabledAt && mayImpersonate(staff);
        const over = session.expiresAt.getTime() <= supportClock();
        if (over || !live || session.organization.deletedAt) {
          await endSupportSessionNow(db, ref, over ? 'expired' : 'revoked', null);
          return undefined;
        }
        return {
          user: session.user,
          sessionId: session.id,
          renewed: false,
          support: { byId: staff.id, by: staff.email, expiresAt: session.expiresAt },
        };
      }
      const now = Date.now();
      const scoped = forOrganization(db, session.organizationId, NOOP_HOOKS);
      if (session.expiresAt.getTime() <= now || session.organization.deletedAt) {
        await scoped.session.deleteMany({ where: { id: session.id } });
        return undefined;
      }
      let renewed = false;
      if (session.expiresAt.getTime() - now < ttlMs / 2) {
        await scoped.session.update({
          where: { id: session.id },
          data: { expiresAt: new Date(now + ttlMs) },
        });
        renewed = true;
      }
      return { user: session.user, sessionId: session.id, renewed, support: null };
    },

    /** The ticket of a support session -> the session token for the cookie (ADR 0019). */
    exchangeSupportTicket: (ticket: string, ip: string) =>
      exchangeTicket(db, supportClock, ticket, ip),

    /** The staff member ends the session of `req.auth` (the end button). */
    async endSupport(
      session: { id: string; organizationId: string; impersonatedBy: string },
      endedBy: EndedBy,
      ip: string,
    ) {
      await endSupportSessionNow(db, session, endedBy, ip);
    },

    /**
     * Read-only: the bucket key behind a cookie token (the user id; `support:<sessionId>` for a support session), or undefined (unknown, expired, organization
     * removed). No renewal and no deletion: the global rate limiter uses it as a bucket key.
     */
    async peekUserId(token: string): Promise<string | undefined> {
      const session = await repo.findSessionByTokenHash(hashToken(token));
      if (!session || session.organization.deletedAt) return undefined;
      const now = session.impersonatedBy ? supportClock() : Date.now();
      if (session.expiresAt.getTime() <= now) return undefined;
      // A staff member's traffic must not use up the owner's own quota (and the other way round).
      return session.impersonatedBy ? `support:${session.id}` : session.user.id;
    },

    async logout(token: string, ip: string) {
      const session = await repo.findSessionByTokenHash(hashToken(token));
      if (!session) return;
      if (session.impersonatedBy) {
        // Not a sign-out of the owner: the staff member leaves, which is journalled as such.
        await endSupportSessionNow(
          db,
          { ...session, impersonatedBy: session.impersonatedBy },
          'staff',
          ip,
        );
        return;
      }
      await forOrganization(db, session.organizationId, NOOP_HOOKS).session.deleteMany({
        where: { id: session.id },
      });
      await emit({ type: 'logout', user: session.user, ip });
    },

    /**
     * The signed-in user changes the own password. The current one is checked under the same
     * attempt counter and lock as sign-in (a stolen session must not allow guessing). EVERY session
     * of the user ends, the calling one too (its token may be the leaked one); returns the token of
     * a fresh session for the caller's cookie.
     */
    async changeOwnPassword(
      user: AuthUser,
      currentPassword: string,
      newPassword: string,
      ip: string,
    ): Promise<string> {
      const found = await repo.findUserByLogin(user.login);
      if (!found || found.id !== user.id) throw invalidCredentials();
      const slot = await repo.reserveLoginAttempt(user.id, new Date(), maxFailed, lockMs);
      if (!slot.granted) throw locked();
      if (!(await verifyPassword(found.passwordHash, currentPassword))) {
        const isLocked = slot.lockedUntil !== null;
        await emit({ type: 'password_change_failed', user, locked: isLocked, ip });
        if (isLocked) throw locked();
        throw new AppError(400, 'wrong_password', 'Поточний пароль невірний');
      }
      const passwordHash = await hashPassword(newPassword);
      const token = randomBytes(32).toString('base64url');
      await forOrganization(db, user.organizationId, NOOP_HOOKS).$transaction(async (tx) => {
        const { count } = await tx.user.updateMany({
          where: { id: user.id, passwordHash: found.passwordHash },
          data: { passwordHash, failedAttempts: 0, lockedUntil: null },
        });
        if (count === 0) {
          throw new AppError(409, 'write_conflict', 'Дані змінилися одночасно, повторіть дію');
        }
        await tx.session.deleteMany({ where: { userId: user.id, impersonatedBy: null } });
        await tx.session.create({
          data: {
            organizationId: user.organizationId,
            userId: user.id,
            tokenHash: hashToken(token),
            expiresAt: new Date(Date.now() + ttlMs),
          },
        });
      });
      // A support session of this owner ends with the old password; its end is journalled.
      await db.$transaction((tx) =>
        endSupportSessionsWhere(tx, { organizationId: user.organizationId, userId: user.id }, null),
      );
      // The failure counter of the account starts from zero (above), so does its mirror.
      phantom.delete(user.login);
      return token;
    },

    /**
     * Checks the current password of a signed-in user for a sensitive change (the own address), under
     * the attempt counter and lock of sign-in: a stolen session cannot guess it. Once the account is
     * locked the answer no longer says whether the guess was right.
     */
    async confirmOwnPassword(user: AuthUser, password: string, ip: string): Promise<void> {
      const found = await repo.findUserByLogin(user.login);
      if (!found || found.id !== user.id) throw invalidCredentials();
      const slot = await repo.reserveLoginAttempt(user.id, new Date(), maxFailed, lockMs);
      if (!slot.granted) throw locked();
      if (!(await verifyPassword(found.passwordHash, password))) {
        const isLocked = slot.lockedUntil !== null;
        await emit({
          type: 'password_change_failed',
          user,
          locked: isLocked,
          ip,
          purpose: 'email',
        });
        if (isLocked) throw locked();
        throw new AppError(403, 'wrong_password', 'Невірний поточний пароль');
      }
      // A right password resets the counter, like a sign-in does.
      await forOrganization(db, user.organizationId, NOOP_HOOKS).user.updateMany({
        where: { id: user.id },
        data: { failedAttempts: 0 },
      });
    },

    async purgeExpired() {
      // Support sessions first: their end is a journal row, and they expire by the support clock.
      for (const { impersonatedBy, ...s } of await repo.findExpiredSupportSessions(
        new Date(supportClock()),
      )) {
        if (impersonatedBy)
          await endSupportSessionNow(db, { ...s, impersonatedBy }, 'expired', null);
      }
      await repo.deleteExpiredSessions(new Date());
      await repo.deleteStaleTokens(new Date());
    },
  };
}
