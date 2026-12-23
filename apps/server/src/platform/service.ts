// Platform sign-in and sessions (ADR 0017, 0038): password + TOTP, an idle timeout that slides and 8
// hours absolute, only the token hash is stored; a short "step-up" mark on the session for the
// sensitive actions (ADR 0038). An unknown, disabled or not-yet-supported account behaves like a wrong password,
// including the lock, so nothing tells whether an email exists. The time tells nothing either: both
// paths hash the password on the same attempts and no refusal is answered before a common minimum.
import { createHash, randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { FastifyBaseLogger } from 'fastify';
import { revokeSupportAccess } from '../auth/impersonation.js';
import { hashPassword, verifyPassword } from '../auth/passwords.js';
import { ipBucketKey } from '../client-ip.js';
import type { PrismaClient } from '../db.js';
import { AppError } from '../http-errors.js';
import { writeSessionEvent, type SessionAction } from './audit.js';
import { isSignInRole, type PlatformUserView } from './roles.js';
import { verifyTotp } from './totp.js';
import type { TotpVault } from './vault.js';

/** The absolute end of a session, whatever its use. */
export const PLATFORM_SESSION_TTL_MS = 8 * 60 * 60 * 1000;
/** Idle timeout when the configuration says nothing (PLATFORM_SESSION_IDLE_MIN). */
export const PLATFORM_SESSION_IDLE_MS = 45 * 60 * 1000;
export const PLATFORM_MAX_FAILED = 5;
export const PLATFORM_LOCK_MS = 5 * 60 * 1000;
/** A fresh step-up code opens the sensitive actions of THIS session for this long (ADR 0038). */
export const PLATFORM_STEP_UP_TTL_MS = 5 * 60 * 1000;
/** Wrong step-up codes per session before it is refused for PLATFORM_LOCK_MS. */
export const PLATFORM_STEP_UP_MAX_FAILED = 5;
/** The expiry of a session is moved only when it gains more than this (spares the database). */
const SLIDE_MIN_GAIN_MS = 60 * 1000;
const MAX_ENTRIES = 10_000;
/** Above the argon2 hash and the database writes that only a real account causes. */
export const PLATFORM_MIN_FAILURE_MS = 500;

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
const invalid = () =>
  new AppError(401, 'invalid_credentials', 'Невірний email, пароль або код підтвердження');
const locked = () =>
  new AppError(423, 'account_locked', 'Забагато невдалих спроб входу. Спробуйте пізніше.');
const stepUpInvalid = () =>
  new AppError(
    400,
    'step_up_invalid',
    'Невірний код або його вже використано. Код, яким ви входили, не підійде: дочекайтеся нового.',
  );
const stepUpLocked = () =>
  new AppError(
    429,
    'step_up_locked',
    'Забагато невдалих спроб підтвердження. Спробуйте за кілька хвилин.',
  );

export type SessionLookup =
  | { status: 'ok'; user: PlatformUserView; sessionId: string }
  | { status: 'forbidden' }
  | { status: 'none' };

export interface PlatformAuthDeps {
  db: PrismaClient;
  vault: TotpVault;
  clock: () => number;
  log: FastifyBaseLogger;
  /** Minimum duration of a refused sign-in (tests). */
  minFailureMs?: number;
  /** Idle timeout of a session (default PLATFORM_SESSION_IDLE_MS). */
  idleMs?: number;
}

export type PlatformAuth = ReturnType<typeof createPlatformAuth>;

export function createPlatformAuth(deps: PlatformAuthDeps) {
  const {
    db,
    vault,
    clock,
    log,
    minFailureMs = PLATFORM_MIN_FAILURE_MS,
    idleMs = PLATFORM_SESSION_IDLE_MS,
  } = deps;

  /**
   * WRONG PASSWORDS are counted per (email, address bucket), in memory, so a stranger who knows an
   * email cannot lock the account for its owner: he only locks his own address (SECURITY.md). It
   * serves unknown, disabled and real accounts alike, so the answers do not tell them apart. The
   * lock of the ACCOUNT (database) is only for a right password with a wrong code.
   */
  const wrongPasswords = new Map<string, { count: number; windowEnd: number; until?: number }>();
  const pairKey = (email: string, ip: string) => `${email}\u0000${ipBucketKey(ip)}`;
  /**
   * Takes a slot BEFORE the password is checked (a burst cannot exceed the limit). `locked`: no
   * password work at all; `locking`: this attempt is the last allowed one, a wrong password sets the
   * lock; `open`: fine.
   */
  const reservePassword = (key: string, now: number): 'open' | 'locking' | 'locked' => {
    let e = wrongPasswords.get(key);
    if (e?.until !== undefined && e.until > now) return 'locked';
    if (!e || e.until !== undefined || e.windowEnd <= now) {
      e = { count: 0, windowEnd: now + PLATFORM_LOCK_MS };
    }
    e.count += 1;
    if (e.count >= PLATFORM_MAX_FAILED) e.until = now + PLATFORM_LOCK_MS;
    wrongPasswords.delete(key);
    wrongPasswords.set(key, e);
    if (wrongPasswords.size > MAX_ENTRIES) {
      wrongPasswords.delete(wrongPasswords.keys().next().value as string);
    }
    return e.until !== undefined ? 'locking' : 'open';
  };
  /** The password was right after all: the slot was not a failure. */
  const refundPassword = (key: string): void => {
    const e = wrongPasswords.get(key);
    if (!e) return;
    e.count -= 1;
    if (e.count <= 0) wrongPasswords.delete(key);
    else delete e.until;
  };

  /** Step-up marks and failures live in memory: a restart only asks for a code again (ADR 0038). */
  const stepUpMarks = new Map<string, number>();
  const stepUpFailures = new Map<string, { count: number; windowEnd: number; until?: number }>();
  const forgetSessions = (ids: string[]) => {
    for (const id of ids) {
      stepUpMarks.delete(id);
      stepUpFailures.delete(id);
    }
  };

  let dummy: Promise<string> | undefined;
  const burnPasswordTime = async (password: string) => {
    dummy ??= hashPassword('medtablo-platform-timing-equalisation');
    await verifyPassword(await dummy, password);
  };

  /** Takes an attempt slot BEFORE the password is checked, so a burst cannot exceed the limit. */
  const reserveAttempt = (id: string, now: Date) =>
    db.$transaction(async (tx) => {
      await tx.platformUser.updateMany({
        where: { id, lockedUntil: { lte: now } },
        data: { failedAttempts: 0, lockedUntil: null },
      });
      const taken = await tx.platformUser.updateMany({
        where: { id, lockedUntil: null, failedAttempts: { lt: PLATFORM_MAX_FAILED } },
        data: { failedAttempts: { increment: 1 } },
      });
      if (taken.count === 0) return { granted: false as const };
      const row = await tx.platformUser.findUniqueOrThrow({
        where: { id },
        select: { failedAttempts: true },
      });
      if (row.failedAttempts < PLATFORM_MAX_FAILED) {
        return { granted: true as const, lockedUntil: null };
      }
      const lockedUntil = new Date(now.getTime() + PLATFORM_LOCK_MS);
      await tx.platformUser.update({ where: { id }, data: { lockedUntil } });
      return { granted: true as const, lockedUntil };
    });

  /** A journal failure must not turn a refused sign-in into a 500. */
  const journal = async (
    actor: { id: string; email: string },
    action: SessionAction,
    ip: string,
  ) => {
    try {
      await writeSessionEvent(db, actor, action, ip);
    } catch (err) {
      log.error({ err, action }, 'platform audit write failed');
    }
  };

  const attemptLogin = async (
    input: { email: string; password: string; code: string },
    ip: string,
    previousToken?: string,
  ): Promise<{ token: string; user: PlatformUserView }> => {
    const nowMs = clock();
    const now = new Date(nowMs);
    const user = await db.platformUser.findUnique({
      where: { email: input.email },
      include: { partner: { select: { status: true } } },
    });

    const key = pairKey(input.email, ip);
    // A suspended partner is an unusable account, like a disabled one (ADR 0050).
    if (
      !user ||
      user.disabledAt ||
      !isSignInRole(user.role) ||
      (user.role === 'partner' && user.partner?.status !== 'active')
    ) {
      const state = reservePassword(key, nowMs);
      if (state !== 'locked') await burnPasswordTime(input.password);
      // No email in the log: it may be a password typed into the wrong box.
      log.warn({ ip }, 'platform sign-in failure for an unusable account');
      throw state === 'open' ? invalid() : locked();
    }

    // The account is locked only after a RIGHT password with wrong codes: then it is locked for
    // everyone, whatever they type (no answer tells a right password from a wrong one).
    if (user.lockedUntil && user.lockedUntil.getTime() > nowMs) throw locked();

    const state = reservePassword(key, nowMs);
    if (state === 'locked') throw locked();
    const passwordOk = await verifyPassword(user.passwordHash, input.password);
    if (!passwordOk) {
      await journal(user, state === 'locking' ? 'login_locked' : 'login_failed', ip);
      throw state === 'open' ? invalid() : locked();
    }
    refundPassword(key);

    const slot = await reserveAttempt(user.id, now);
    if (!slot.granted) throw locked();

    const secret = vault.decrypt(user.id, user.totpSecretEnc);
    if (!secret) log.error({ userId: user.id }, 'TOTP secret does not open: check the key secret');
    const step = secret ? verifyTotp(secret, input.code, nowMs, user.lastTotpStep) : null;

    const token = randomBytes(32).toString('base64url');
    const created =
      step !== null
        ? await db.$transaction(async (tx) => {
            // Conditional: a parallel use of the same code, a lock set meanwhile, a changed
            // password or a disabled account all win over this sign-in.
            const updated = await tx.platformUser.updateMany({
              where: {
                id: user.id,
                passwordHash: user.passwordHash,
                disabledAt: null,
                lastTotpStep: { lt: step },
                OR: [{ lockedUntil: null }, { lockedUntil: slot.lockedUntil }],
              },
              data: { failedAttempts: 0, lockedUntil: null, lastTotpStep: step },
            });
            if (updated.count === 0) return false;
            await tx.platformSession.deleteMany({
              where: {
                OR: [
                  { userId: user.id, expiresAt: { lte: now } },
                  ...(previousToken ? [{ tokenHash: hashToken(previousToken) }] : []),
                ],
              },
            });
            await tx.platformSession.create({
              data: {
                userId: user.id,
                tokenHash: hashToken(token),
                createdAt: now,
                expiresAt: new Date(nowMs + Math.min(idleMs, PLATFORM_SESSION_TTL_MS)),
              },
            });
            await writeSessionEvent(tx, user, 'login', ip);
            return true;
          })
        : false;

    if (!created) {
      // The slot is already counted; `lockedUntil` is set only by the last allowed attempt.
      await journal(user, slot.lockedUntil ? 'login_locked' : 'login_failed', ip);
      throw slot.lockedUntil ? locked() : invalid();
    }
    return {
      token,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        partnerId: user.partnerId,
      },
    };
  };

  return {
    async login(
      input: { email: string; password: string; code: string },
      ip: string,
      previousToken?: string,
    ): Promise<{ token: string; user: PlatformUserView }> {
      const started = performance.now();
      try {
        return await attemptLogin(input, ip, previousToken);
      } catch (err) {
        await sleep(Math.max(0, minFailureMs - (performance.now() - started)));
        throw err;
      }
    },

    /**
     * Reads the user on every call: disabling an account or changing its role acts at once. The idle
     * timeout slides (the expiry moves on use) but never past the absolute end, 8 hours after sign-in.
     */
    async authenticate(token: string): Promise<SessionLookup> {
      const session = await db.platformSession.findUnique({
        where: { tokenHash: hashToken(token) },
        include: { user: { include: { partner: { select: { status: true } } } } },
      });
      if (!session) return { status: 'none' };
      const now = clock();
      const absoluteEnd = session.createdAt.getTime() + PLATFORM_SESSION_TTL_MS;
      if (
        session.expiresAt.getTime() <= now ||
        absoluteEnd <= now ||
        session.user.disabledAt !== null ||
        // A suspended partner loses its sessions at once (ADR 0050).
        (session.user.role === 'partner' && session.user.partner?.status !== 'active')
      ) {
        await db.platformSession.deleteMany({ where: { id: session.id } });
        forgetSessions([session.id]);
        return { status: 'none' };
      }
      const { id, email, name, role, partnerId } = session.user;
      if (!isSignInRole(role)) return { status: 'forbidden' };
      const slid = Math.min(now + idleMs, absoluteEnd);
      if (slid - session.expiresAt.getTime() > SLIDE_MIN_GAIN_MS) {
        // Best effort: a failed write must not sign the user out of a valid session.
        await db.platformSession
          .updateMany({ where: { id: session.id }, data: { expiresAt: new Date(slid) } })
          .catch((err: unknown) => log.error({ err }, 'platform session slide failed'));
      }
      return {
        status: 'ok',
        user: { id, email, name, role, partnerId },
        sessionId: session.id,
      };
    },

    /** True while this session has a fresh step-up (ADR 0038). */
    hasStepUp(sessionId: string): boolean {
      const until = stepUpMarks.get(sessionId);
      return until !== undefined && until > clock();
    },

    /** When the step-up of this session ends, or null. */
    stepUpUntil(sessionId: string): number | null {
      const until = stepUpMarks.get(sessionId);
      return until !== undefined && until > clock() ? until : null;
    },

    /**
     * Checks a FRESH authenticator code (a step after the last one used by this account, so the code
     * of the sign-in does not do) and marks the session for PLATFORM_STEP_UP_TTL_MS. Failures are
     * counted per SESSION, never on the account: a stolen session cannot lock the owner out.
     */
    async stepUp(
      actor: { id: string; email: string },
      sessionId: string,
      code: string,
      ip: string,
    ): Promise<{ until: number }> {
      const started = performance.now();
      try {
        const nowMs = clock();
        const failures = stepUpFailures.get(sessionId);
        if (failures?.until !== undefined) {
          if (failures.until > nowMs) throw stepUpLocked();
          stepUpFailures.delete(sessionId);
        }
        // Take the slot BEFORE the check, so a parallel burst cannot exceed the limit.
        // Counted in a 5 minute window: old failures expire, they do not pile up for the whole session.
        let taken = stepUpFailures.get(sessionId);
        if (!taken || taken.windowEnd <= nowMs) {
          taken = { count: 0, windowEnd: nowMs + PLATFORM_LOCK_MS };
        }
        taken.count += 1;
        if (taken.count >= PLATFORM_STEP_UP_MAX_FAILED) taken.until = nowMs + PLATFORM_LOCK_MS;
        stepUpFailures.set(sessionId, taken);
        if (stepUpFailures.size > MAX_ENTRIES) {
          stepUpFailures.delete(stepUpFailures.keys().next().value as string);
        }

        const user = await db.platformUser.findUnique({ where: { id: actor.id } });
        const secret = user && !user.disabledAt ? vault.decrypt(user.id, user.totpSecretEnc) : null;
        const step = user && secret ? verifyTotp(secret, code, nowMs, user.lastTotpStep) : null;
        const used =
          user && step !== null
            ? await db.platformUser.updateMany({
                where: { id: user.id, disabledAt: null, lastTotpStep: { lt: step } },
                data: { lastTotpStep: step },
              })
            : null;
        if (!used || used.count !== 1) {
          await journal(actor, 'step_up_failed', ip);
          throw taken.until !== undefined ? stepUpLocked() : stepUpInvalid();
        }
        stepUpFailures.delete(sessionId);
        const until = clock() + PLATFORM_STEP_UP_TTL_MS;
        stepUpMarks.set(sessionId, until);
        await journal(actor, 'step_up', ip);
        return { until };
      } catch (err) {
        await sleep(Math.max(0, minFailureMs - (performance.now() - started)));
        throw err;
      }
    },

    async logout(token: string, ip: string): Promise<void> {
      const session = await db.platformSession.findUnique({
        where: { tokenHash: hashToken(token) },
        include: { user: { select: { id: true, email: true } } },
      });
      if (!session) return;
      await db.$transaction(async (tx) => {
        const { count } = await tx.platformSession.deleteMany({ where: { id: session.id } });
        if (count > 0) await writeSessionEvent(tx, session.user, 'logout', ip);
      });
      forgetSessions([session.id]);
    },

    /** "Sign out everywhere": every session of the user, this one included. Returns how many. */
    async logoutAll(actor: { id: string; email: string }, ip: string): Promise<number> {
      const rows = await db.platformSession.findMany({
        where: { userId: actor.id },
        select: { id: true },
      });
      const ids = rows.map((r) => r.id);
      await db.$transaction(async (tx) => {
        await tx.platformSession.deleteMany({ where: { id: { in: ids } } });
        // Open support sessions in clinic cabinets and unspent tickets end too; each ending is
        // journalled on both sides by revokeSupportAccess (ADR 0019).
        await revokeSupportAccess(tx, actor, ip);
        await writeSessionEvent(tx, actor, 'logout_all', ip);
      });
      forgetSessions(ids);
      return ids.length;
    },

    async purgeExpired(): Promise<void> {
      const now = new Date(clock());
      await db.platformSession.deleteMany({ where: { expiresAt: { lte: now } } });
      for (const [id, until] of stepUpMarks) if (until <= now.getTime()) stepUpMarks.delete(id);
      // Support tickets are worthless a minute after they were made (ADR 0019).
      await db.impersonationTicket.deleteMany({ where: { expiresAt: { lte: now } } });
      // Setup links (ADR 0023) live 30 minutes; the rows are only hashes, but there is no reason to keep them.
      await db.platformSetupToken.deleteMany({ where: { expiresAt: { lte: now } } });
    },
  };
}
