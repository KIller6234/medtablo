// Platform sign-in and sessions (ADR 0017): password + TOTP, 8 hours absolute, only the token hash
// is stored. An unknown, disabled or not-yet-supported account behaves like a wrong password,
// including the lock, so nothing tells whether an email exists. The time tells nothing either: both
// paths hash the password on the same attempts and no refusal is answered before a common minimum.
import { createHash, randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { FastifyBaseLogger } from 'fastify';
import { hashPassword, verifyPassword } from '../auth/passwords.js';
import type { PrismaClient } from '../db.js';
import { AppError } from '../http-errors.js';
import { writeSessionEvent, type SessionAction } from './audit.js';
import { isMvpRole, type PlatformUserView } from './roles.js';
import { verifyTotp } from './totp.js';
import type { TotpVault } from './vault.js';

export const PLATFORM_SESSION_TTL_MS = 8 * 60 * 60 * 1000;
export const PLATFORM_MAX_FAILED = 5;
export const PLATFORM_LOCK_MS = 5 * 60 * 1000;
const PHANTOM_MAX_ENTRIES = 10_000;
/** Above the argon2 hash and the database writes that only a real account causes. */
export const PLATFORM_MIN_FAILURE_MS = 500;

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
const invalid = () =>
  new AppError(401, 'invalid_credentials', 'Невірний email, пароль або код підтвердження');
const locked = () =>
  new AppError(423, 'account_locked', 'Забагато невдалих спроб входу. Спробуйте пізніше.');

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
}

export type PlatformAuth = ReturnType<typeof createPlatformAuth>;

export function createPlatformAuth(deps: PlatformAuthDeps) {
  const { db, vault, clock, log, minFailureMs = PLATFORM_MIN_FAILURE_MS } = deps;
  const phantom = new Map<string, { count: number; until?: number }>();
  /**
   * Counts an attempt on an account that cannot sign in. `locked`: it was already locked, so no
   * password work (as for a real account); `locking`: this attempt sets the lock.
   */
  const phantomAttempt = (email: string, now: number): 'open' | 'locking' | 'locked' => {
    let e = phantom.get(email);
    if (e?.until !== undefined && e.until > now) return 'locked';
    if (!e || e.until !== undefined) e = { count: 0 };
    e.count += 1;
    if (e.count >= PLATFORM_MAX_FAILED) e.until = now + PLATFORM_LOCK_MS;
    phantom.delete(email);
    phantom.set(email, e);
    if (phantom.size > PHANTOM_MAX_ENTRIES) phantom.delete(phantom.keys().next().value as string);
    return e.until !== undefined ? 'locking' : 'open';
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
    const user = await db.platformUser.findUnique({ where: { email: input.email } });

    if (!user || user.disabledAt || !isMvpRole(user.role)) {
      const state = phantomAttempt(input.email, nowMs);
      if (state !== 'locked') await burnPasswordTime(input.password);
      // No email in the log: it may be a password typed into the wrong box.
      log.warn({ ip }, 'platform sign-in failure for an unusable account');
      throw state === 'open' ? invalid() : locked();
    }

    const slot = await reserveAttempt(user.id, now);
    if (!slot.granted) throw locked();

    const passwordOk = await verifyPassword(user.passwordHash, input.password);
    const secret = vault.decrypt(user.id, user.totpSecretEnc);
    if (!secret) log.error({ userId: user.id }, 'TOTP secret does not open: check the key secret');
    const step = secret ? verifyTotp(secret, input.code, nowMs, user.lastTotpStep) : null;

    const token = randomBytes(32).toString('base64url');
    const created =
      passwordOk && step !== null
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
                expiresAt: new Date(nowMs + PLATFORM_SESSION_TTL_MS),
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
      user: { id: user.id, email: user.email, name: user.name, role: user.role },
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

    /** Reads the user on every call: disabling an account or changing its role acts at once. */
    async authenticate(token: string): Promise<SessionLookup> {
      const session = await db.platformSession.findUnique({
        where: { tokenHash: hashToken(token) },
        include: { user: true },
      });
      if (!session) return { status: 'none' };
      if (session.expiresAt.getTime() <= clock() || session.user.disabledAt) {
        await db.platformSession.deleteMany({ where: { id: session.id } });
        return { status: 'none' };
      }
      const { id, email, name, role } = session.user;
      if (!isMvpRole(role)) return { status: 'forbidden' };
      return { status: 'ok', user: { id, email, name, role }, sessionId: session.id };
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
    },

    async purgeExpired(): Promise<void> {
      const now = new Date(clock());
      await db.platformSession.deleteMany({ where: { expiresAt: { lte: now } } });
      // Support tickets are worthless a minute after they were made (ADR 0019).
      await db.impersonationTicket.deleteMany({ where: { expiresAt: { lte: now } } });
      // Setup links (ADR 0023) live 30 minutes; the rows are only hashes, but there is no reason to keep them.
      await db.platformSetupToken.deleteMany({ where: { expiresAt: { lte: now } } });
    },
  };
}
