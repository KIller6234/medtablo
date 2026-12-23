// The public side of the superadmin setup link (ADR 0023): look at the link, then in two steps set
// the password and confirm the authenticator. Nothing is written to the user until the code is
// right; then the link is spent, the password and TOTP secret are stored and the user is enabled
// in one transaction. A bad link, an expired, spent, foreign or unfinished one all answer the same.
import { setTimeout as sleep } from 'node:timers/promises';
import type { FastifyBaseLogger } from 'fastify';
import { z } from 'zod';
import { hashPassword } from '../../auth/passwords.js';
import type { PrismaClient } from '../../db.js';
import { AppError } from '../../http-errors.js';
import { writePlatformAudit } from '../audit.js';
import { PLATFORM_PASSWORD_MIN } from '../create-user.js';
import { isSignInRole } from '../roles.js';
import { base32Decode, base32Encode, generateTotpSecret, otpauthUri, verifyTotp } from '../totp.js';
import type { TotpVault } from '../vault.js';
import {
  hashSetupToken,
  isSetupTokenShape,
  SETUP_MAX_CODE_ATTEMPTS,
  SETUP_PENDING_MARKER,
} from './pending.js';

/** Above the argon2 hash: a refusal never comes back faster than this. */
export const SETUP_MIN_FAILURE_MS = 300;

export const invalidLink = () =>
  new AppError(
    400,
    'invalid_setup_link',
    'Посилання недійсне або термін його дії минув. Попросіть власника платформи або адміністратора сервера видати нове.',
  );
const invalidCode = () =>
  new AppError(400, 'invalid_code', 'Невірний код підтвердження. Перевірте код у застосунку.');
const attemptsSpent = () =>
  new AppError(
    400,
    'setup_attempts_exceeded',
    'Забагато невірних кодів: посилання більше не діє. Попросіть власника платформи або адміністратора сервера видати нове.',
  );

/** Same rules as the command-line tools: 12 to 256 characters, not the email. */
export function passwordProblem(password: string, email: string): string | null {
  if (password.length < PLATFORM_PASSWORD_MIN) {
    return `Пароль має містити щонайменше ${PLATFORM_PASSWORD_MIN} символів`;
  }
  if (password.length > 256) return 'Пароль задовгий (до 256 символів)';
  if (password.toLowerCase() === email) return 'Пароль не має збігатися з email';
  return null;
}

const statePayload = z.object({
  tid: z.string(),
  hash: z.string(),
  secret: z.string().regex(/^[A-Z2-7]+$/),
});

export interface SetupDeps {
  db: PrismaClient;
  vault: TotpVault;
  clock: () => number;
  log: FastifyBaseLogger;
  minFailureMs?: number;
}

export type SetupService = ReturnType<typeof createSetupService>;

export function createSetupService(deps: SetupDeps) {
  const { db, vault, clock, log, minFailureMs = SETUP_MIN_FAILURE_MS } = deps;
  /** The same argon2 work a real link causes, so a bad link is not faster. */
  const burnPasswordTime = async (password: string) => {
    await hashPassword(password.slice(0, 256));
  };

  /** The open link and the user it belongs to, or null for every kind of unusable link. */
  const find = async (token: string) => {
    if (!isSetupTokenShape(token)) return null;
    const row = await db.platformSetupToken.findUnique({
      where: { tokenHash: hashSetupToken(token) },
      include: { platformUser: true },
    });
    if (!row || row.usedAt !== null || row.expiresAt.getTime() <= clock()) return null;
    const user = row.platformUser;
    // Only a user still awaiting the setup: a finished or disabled account cannot be taken over.
    if (user.passwordHash !== SETUP_PENDING_MARKER || user.disabledAt === null) return null;
    if (!isSignInRole(user.role)) return null;
    return { id: row.id, user };
  };

  /** Every refusal waits for the common minimum, so the time tells nothing about the link. */
  const guarded = async <T>(work: () => Promise<T>): Promise<T> => {
    const started = performance.now();
    try {
      return await work();
    } catch (err) {
      await sleep(Math.max(0, minFailureMs - (performance.now() - started)));
      throw err;
    }
  };

  return {
    /** The address the link was made for, nothing else. */
    inspect: (token: string): Promise<{ email: string }> =>
      guarded(async () => {
        const found = await find(token);
        if (!found) throw invalidLink();
        return { email: found.user.email };
      }),

    /** Step 1: checks the password, makes the TOTP secret and seals both into `state`. */
    start: (
      token: string,
      password: string,
    ): Promise<{ secret: string; uri: string; state: string }> =>
      guarded(async () => {
        const found = await find(token);
        if (!found) {
          await burnPasswordTime(password);
          throw invalidLink();
        }
        const { user } = found;
        const problem = passwordProblem(password, user.email);
        if (problem) throw new AppError(400, 'weak_password', problem);
        const hash = await hashPassword(password);
        const secret = base32Encode(generateTotpSecret());
        const state = vault.encrypt(
          user.id,
          Buffer.from(JSON.stringify({ tid: found.id, hash, secret })),
        );
        return { secret, uri: otpauthUri(user.email, secret), state };
      }),

    /** Step 2: the code from the authenticator turns the sealed state into the account. */
    complete: (token: string, state: string, code: string, ip: string): Promise<void> =>
      guarded(async () => {
        const found = await find(token);
        if (!found) throw invalidLink();
        const { user } = found;
        const opened = vault.decrypt(user.id, state);
        let payload: z.infer<typeof statePayload> | null = null;
        try {
          const parsed = statePayload.safeParse(
            opened ? (JSON.parse(opened.toString('utf8')) as unknown) : null,
          );
          payload = parsed.success && parsed.data.tid === found.id ? parsed.data : null;
        } catch {
          payload = null;
        }
        // A state of another link or a damaged one is as good as a wrong link.
        if (!payload) throw invalidLink();

        // The attempt slot is taken BEFORE the code is checked, so a burst cannot exceed the limit.
        const slot = await db.platformUser.updateMany({
          where: { id: user.id, failedAttempts: { lt: SETUP_MAX_CODE_ATTEMPTS } },
          data: { failedAttempts: { increment: 1 } },
        });
        if (slot.count === 0) {
          await db.platformSetupToken.updateMany({
            where: { id: found.id, usedAt: null },
            data: { usedAt: new Date(clock()) },
          });
          throw attemptsSpent();
        }
        const nowMs = clock();
        const step = verifyTotp(base32Decode(payload.secret), code, nowMs, 0);
        if (step === null) {
          if (user.failedAttempts + 1 >= SETUP_MAX_CODE_ATTEMPTS) {
            await db.platformSetupToken.updateMany({
              where: { id: found.id, usedAt: null },
              data: { usedAt: new Date(nowMs) },
            });
            throw attemptsSpent();
          }
          throw invalidCode();
        }

        const now = new Date(nowMs);
        await db.$transaction(async (tx) => {
          // Conditional: of two parallel uses of the same link only one gets count 1.
          const claimed = await tx.platformSetupToken.updateMany({
            where: { id: found.id, usedAt: null, expiresAt: { gt: now } },
            data: { usedAt: now },
          });
          if (claimed.count === 0) throw invalidLink();
          const enabled = await tx.platformUser.updateMany({
            where: {
              id: user.id,
              passwordHash: SETUP_PENDING_MARKER,
              disabledAt: { not: null },
              role: user.role,
            },
            data: {
              passwordHash: payload.hash,
              totpSecretEnc: vault.encrypt(user.id, base32Decode(payload.secret)),
              lastTotpStep: step,
              failedAttempts: 0,
              lockedUntil: null,
              disabledAt: null,
              // Never written for others: the value read above may be revoked by now.
              ...(user.role === 'owner' ? { canImpersonate: true } : {}),
            },
          });
          if (enabled.count === 0) throw invalidLink();
          // No session can exist for a user that never signed in; still, none must survive.
          await tx.platformSession.deleteMany({ where: { userId: user.id } });
          await writePlatformAudit(tx, {
            actor: { id: user.id, email: user.email },
            ip,
            action: 'platform_user.setup_completed',
            entity: 'platform_user',
            entityId: user.id,
            after: { email: user.email, role: user.role, totp: true },
            reason: 'Password and authenticator set through the one-time setup link',
          });
        });
        log.info({ userId: user.id }, 'platform user finished the setup');
      }),
  };
}
