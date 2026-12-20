// Accepting an invitation and "forgot password" (P1.17, ADR 0022). Both are public: they run before
// anyone is signed in, so every answer is the same whatever exists, and every token is one-time.
import { createHash, randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  MAX_USERS_PER_ORG,
  TOKEN_RE,
  type invitationAcceptSchema,
  type passwordResetConfirmSchema,
} from '@medtablo/shared';
import type { FastifyBaseLogger } from 'fastify';
import type { z } from 'zod';
import type { AuditWriter } from '../audit/index.js';
import type { Config } from '../config.js';
import type { PrismaClient } from '../db.js';
import { AppError } from '../http-errors.js';
import {
  cabinetLink,
  customizeMail,
  maskEmail,
  passwordResetMail,
  RESET_TTL_MS,
  type MailTransport,
} from '../mail/index.js';
import { assertCanCreate, type Entitlements } from '../platform/entitlements/index.js';
import { forOrganization, NOOP_HOOKS } from '../tenant.js';
import { isUniqueViolation, withConflictRetry } from '../tx-errors.js';
import { mayGrant } from '../users/invitations.js';
import { loginIsForeignAddress, RESERVED_LOGINS } from '../users/service.js';
import { BoundedTtlCache } from '../rate-limit.js';
import { endSupportSessionsWhere } from './impersonation.js';
import { hashPassword } from './passwords.js';
import { hashToken } from './token.js';
import { unscopedAuthRepo } from './unscoped.js';

/** One answer for a link that is unknown, malformed, used, revoked, expired or of a removed clinic. */
const invalidInvitation = () =>
  new AppError(400, 'invalid_invitation', 'Запрошення недійсне або вже використане');
const invalidResetLink = () =>
  new AppError(400, 'invalid_reset_link', 'Посилання недійсне, прострочене або вже використане');

const HOUR_MS = 60 * 60_000;
/** Per address (all accounts that share it) and per sender IP + account: reset mails an hour. */
const RESET_PER_ADDRESS = 3;
const RESET_PER_IP_ACCOUNT = 3;
const KEY_CAP = 10_000;
/** A link younger than this is neither replaced nor mailed again: a stranger cannot kill a fresh one. */
const FRESH_LINK_MS = 60_000;
const MATCHES_MAX = 10;
const clinicName = (o: { name: string; displayName: string | null }) => o.displayName ?? o.name;
/** E-mail of a login that is one: the only address an account without `email` can be written to. */
const looksLikeEmail = (v: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v);

export interface RecoveryDeps {
  db: PrismaClient;
  config: Config;
  transport: MailTransport;
  audit: AuditWriter;
  entitlements: Entitlements;
  log: FastifyBaseLogger;
  clock: () => number;
  /** Fixed wait of a reset request (default 400 ms, plus up to 25 % jitter): known and unknown identifiers look alike. */
  resetMinMs: number;
}

export type RecoveryService = ReturnType<typeof createRecoveryService>;

export function createRecoveryService(deps: RecoveryDeps) {
  const { db, config, transport, audit, entitlements, log, clock, resetMinMs } = deps;
  const repo = unscopedAuthRepo(db);
  const pending = new Set<Promise<void>>();

  // Hourly counters with a bounded memory: when full, the OLDEST keys go (never a mass reset).
  const counters = new BoundedTtlCache<{ count: number; until: number }>(KEY_CAP, clock);
  const used = (key: string): number => counters.get(key)?.value.count ?? 0;
  const bump = (key: string): void => {
    const now = clock();
    const cur = counters.get(key)?.value ?? { count: 0, until: now + HOUR_MS };
    cur.count += 1;
    counters.set(key, cur, Math.max(1, cur.until - now));
  };
  const sha = (v: string) => createHash('sha256').update(v).digest('hex');

  const background = (work: Promise<void>) => {
    const tracked = work.catch((err: unknown) => {
      log.error({ err: { message: (err as Error).message } }, 'password reset follow-up failed');
    });
    pending.add(tracked);
    void tracked.finally(() => pending.delete(tracked));
  };

  /**
   * The accounts an identifier points at and where each is written to (nothing without an address).
   * An address shared by several accounts gets one mail per account, each naming its clinic; the
   * hourly limit per address caps the total, so nothing is dropped by an arbitrary cut.
   */
  async function findTargets(identifier: string) {
    const found: {
      user: { id: string; organizationId: string; login: string };
      to: string;
      clinic: string;
    }[] = [];
    const seen = new Set<string>();
    const add = (
      user: { id: string; organizationId: string; login: string },
      to: string,
      org: { name: string; displayName: string | null },
    ) => {
      if (seen.has(user.id) || found.length >= MATCHES_MAX) return;
      seen.add(user.id);
      found.push({ user, to, clinic: clinicName(org) });
    };
    // By login AND by address at once: a login equal to somebody's address never hides that
    // person's own account.
    const byLogin = await repo.findUserByLogin(identifier);
    if (byLogin && !byLogin.organization.deletedAt) {
      const to = byLogin.email ?? (looksLikeEmail(byLogin.login) ? byLogin.login : null);
      if (to) add(byLogin, to, byLogin.organization);
    }
    if (looksLikeEmail(identifier)) {
      for (const user of await repo.findUsersByEmail(identifier, MATCHES_MAX)) {
        add(user, identifier, user.organization);
      }
    }
    return found;
  }

  async function processReset(identifier: string, ip: string): Promise<void> {
    const nowMs = clock();
    for (const { user, to, clinic } of await findTargets(identifier)) {
      // Per sender and account, and per address over all accounts: a stranger's requests cannot use
      // up the share of the real owner, and an address is not mailed more than a few times an hour.
      const ipKey = `ip:${sha(ip)}:${user.id}`;
      const addrKey = `addr:${sha(to)}`;
      if (used(ipKey) >= RESET_PER_IP_ACCOUNT || used(addrKey) >= RESET_PER_ADDRESS) continue;
      const token = randomBytes(32).toString('base64url');
      const scoped = forOrganization(db, user.organizationId, NOOP_HOOKS);
      const issued = await scoped.$transaction(async (tx) => {
        const fresh = await tx.passwordResetToken.count({
          where: {
            userId: user.id,
            usedAt: null,
            createdAt: { gt: new Date(nowMs - FRESH_LINK_MS) },
          },
        });
        if (fresh > 0) return false;
        // A newer request cancels the older, unused links of the account.
        await tx.passwordResetToken.deleteMany({ where: { userId: user.id, usedAt: null } });
        await tx.passwordResetToken.create({
          data: {
            organizationId: user.organizationId,
            userId: user.id,
            tokenHash: hashToken(token),
            createdAt: new Date(nowMs),
            expiresAt: new Date(nowMs + RESET_TTL_MS),
          },
        });
        return true;
      });
      if (!issued) continue;
      // Only a link really issued counts: a request cut off as "fresh" costs the owner nothing.
      bump(ipKey);
      bump(addrKey);
      let delivered = true;
      try {
        const link = cabinetLink(config, 'reset-password', token);
        const mail = await customizeMail(db, config, {
          organizationId: user.organizationId,
          kind: 'password_reset',
          base: passwordResetMail({ link, login: user.login, clinic }),
          vars: { orgName: clinic, userName: user.login, link, ttlMs: RESET_TTL_MS },
          log,
        });
        await transport.send({
          to,
          // Repeated while the link works; a newer request of the account replaces it.
          retry: {
            key: `reset:${user.id}`,
            stillWanted: async () =>
              (await scoped.passwordResetToken.count({
                where: {
                  tokenHash: hashToken(token),
                  usedAt: null,
                  expiresAt: { gt: new Date(clock()) },
                },
              })) > 0,
          },
          ...mail,
        });
      } catch (err) {
        delivered = false;
        log.error(
          { err: { message: (err as Error).message }, kind: 'password_reset' },
          'reset mail failed',
        );
      }
      await audit.write({
        organizationId: user.organizationId,
        userId: user.id,
        actor: user.login,
        ip,
        action: 'password.reset.request',
        entity: 'account',
        entityId: user.id,
        details: { email: maskEmail(to), delivered },
      });
    }
  }

  return {
    /** Resolves when the mails and journal rows of finished requests are done (tests, shutdown). */
    async idle(): Promise<void> {
      while (pending.size > 0) await Promise.allSettled([...pending]);
    },

    /**
     * Creates the account of an invitation. The hash of the password is computed before the token
     * is looked at, so a bad link costs the same time as a good one. The claim of the invitation
     * and the account are one SERIALIZABLE transaction: a refusal (limit, taken login) leaves the
     * invitation usable, and two parallel uses cannot both win.
     */
    async acceptInvitation(
      input: z.output<typeof invitationAcceptSchema>,
      ip: string,
    ): Promise<void> {
      // A token of the wrong shape cannot exist: refuse at once, with the same answer.
      if (!TOKEN_RE.test(input.token)) throw invalidInvitation();
      const passwordHash = await hashPassword(input.password);
      const now = new Date(clock());
      const row = await repo.findInvitationByTokenHash(hashToken(input.token));
      if (
        !row ||
        row.usedAt ||
        row.revokedAt ||
        row.expiresAt.getTime() <= now.getTime() ||
        row.organization.deletedAt
      ) {
        throw invalidInvitation();
      }
      if (RESERVED_LOGINS.has(input.login)) {
        throw new AppError(
          409,
          'login_reserved',
          'Цей логін зарезервований системою, оберіть інший',
        );
      }
      if (loginIsForeignAddress(input.login, row.email)) {
        throw new AppError(409, 'login_reserved', 'Логін не може бути чужою поштовою адресою');
      }
      const { organizationId } = row;
      const scoped = forOrganization(db, organizationId, NOOP_HOOKS);
      await entitlements.preload(organizationId);
      let user;
      try {
        user = await withConflictRetry(() =>
          scoped.$transaction(
            async (tx) => {
              const claimed = await tx.invitation.updateMany({
                where: { id: row.id, usedAt: null, revokedAt: null, expiresAt: { gt: now } },
                data: { usedAt: now },
              });
              if (claimed.count === 0) throw invalidInvitation();
              // The person who invited must still exist and still be allowed to hand out this role.
              if (row.invitedByUserId) {
                const inviter = await tx.user.findFirst({
                  where: { id: row.invitedByUserId },
                  select: { role: true },
                });
                if (!inviter || !mayGrant(inviter.role, row.role)) throw invalidInvitation();
              }
              await assertCanCreate(entitlements, organizationId, 'users', tx);
              if ((await tx.user.count()) >= MAX_USERS_PER_ORG) {
                throw new AppError(
                  409,
                  'too_many_users',
                  'Досягнуто максимальну кількість користувачів',
                );
              }
              return tx.user.create({
                data: {
                  organizationId,
                  login: input.login,
                  name: input.name,
                  email: row.email,
                  // The invitation went to this address and the link was used (ADR 0028).
                  emailVerifiedAt: now,
                  role: row.role,
                  // Copied as is: dropping vanished ids could leave an empty list = every branch.
                  branchIds: row.branchIds,
                  passwordHash,
                },
                select: { id: true, login: true, role: true },
              });
            },
            { isolationLevel: 'Serializable' },
          ),
        );
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        // The login, or the single owner slot, was taken a moment ago.
        const taken = await db.user.findUnique({
          where: { login: input.login },
          select: { id: true },
        });
        if (taken) throw new AppError(409, 'login_taken', 'Такий логін уже зайнятий');
        throw new AppError(409, 'owner_exists', 'У закладу вже є власник');
      }
      await audit.write({
        organizationId,
        userId: user.id,
        actor: user.login,
        ip,
        action: 'invitation.accept',
        entity: 'invitation',
        entityId: row.id,
        details: { role: user.role },
      });
    },

    /**
     * "Forgot password": the answer and its timing do not depend on whether the login or address is
     * known. ALL the work (lookups, tokens, mails, journal) runs after the answer is decided; the
     * response waits a fixed time with a little jitter, the same for every identifier.
     */
    async requestReset(identifier: string, ip: string): Promise<void> {
      background(processReset(identifier, ip));
      await sleep(resetMinMs + Math.random() * resetMinMs * 0.25);
    },

    /**
     * Sets the new password for a valid link: claims the token, writes the password, clears the
     * failed-attempt counter and the lock, and ends every session of the account (support
     * sessions through their own journalled path).
     */
    async confirmReset(
      input: z.output<typeof passwordResetConfirmSchema>,
      ip: string,
    ): Promise<void> {
      if (!TOKEN_RE.test(input.token)) throw invalidResetLink();
      const passwordHash = await hashPassword(input.password);
      const now = new Date(clock());
      const row = await repo.findResetTokenByTokenHash(hashToken(input.token));
      if (
        !row ||
        row.usedAt ||
        row.expiresAt.getTime() <= now.getTime() ||
        row.organization.deletedAt
      ) {
        throw invalidResetLink();
      }
      if (input.password.toLowerCase() === row.user.login) {
        throw new AppError(400, 'password_is_login', 'Пароль не може збігатися з логіном');
      }
      const { organizationId, userId } = row;
      await forOrganization(db, organizationId, NOOP_HOOKS).$transaction(async (tx) => {
        const claimed = await tx.passwordResetToken.updateMany({
          where: { id: row.id, usedAt: null, expiresAt: { gt: now } },
          data: { usedAt: now },
        });
        if (claimed.count === 0) throw invalidResetLink();
        // The password is written before the sessions go: a sign-in with the old one that runs in
        // parallel either fails or has its session removed here.
        await tx.user.updateMany({
          where: { id: userId },
          data: { passwordHash, failedAttempts: 0, lockedUntil: null },
        });
        // The link went to the address of the account: whoever used it reads that mailbox.
        await tx.user.updateMany({
          where: { id: userId, emailVerifiedAt: null },
          data: { emailVerifiedAt: now, emailVerifyTokenHash: null, emailVerifyExpiresAt: null },
        });
        await tx.session.deleteMany({ where: { userId, impersonatedBy: null } });
        await tx.passwordResetToken.deleteMany({ where: { userId, usedAt: null } });
      });
      await db.$transaction((tx) => endSupportSessionsWhere(tx, { organizationId, userId }, null));
      await audit.write({
        organizationId,
        userId,
        actor: row.user.login,
        ip,
        action: 'password.reset.confirm',
        entity: 'account',
        entityId: userId,
      });
    },
  };
}
