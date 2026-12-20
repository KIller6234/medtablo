// Confirmation of the e-mail of a user (R2.1, ADR 0028): one pending one-time token per user, the
// confirm (public: the link may be opened anywhere) and the resend (signed in, limited).
import { randomBytes } from 'node:crypto';
import { TOKEN_RE } from '@medtablo/shared';
import type { FastifyBaseLogger } from 'fastify';
import type { AuditWriter } from '../audit/index.js';
import type { Config } from '../config.js';
import type { PrismaClient } from '../db.js';
import { AppError, PublicAppError } from '../http-errors.js';
import {
  cabinetLink,
  customizeMail,
  EMAIL_VERIFY_TTL_MS,
  emailVerificationMail,
  maskEmail,
  type MailTransport,
} from '../mail/index.js';
import { BoundedTtlCache } from '../rate-limit.js';
import type { RecipientLimiter } from '../users/invitation-limits.js';
import { forOrganization, NOOP_HOOKS } from '../tenant.js';
import { hashToken } from './token.js';
import { unscopedAuthRepo } from './unscoped.js';

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
/** One mail per user per minute, 5 an hour, 10 a day: resend and address changes share the budget. */
export const RESEND_COOLDOWN_MS = 60_000;
export const MAILS_PER_HOUR = 5;
export const MAILS_PER_DAY = 10;
const KEY_CAP = 10_000;

const invalidLink = () =>
  new AppError(
    400,
    'invalid_verification_link',
    'Посилання недійсне, прострочене або вже використане',
  );

export type IssueResult =
  | { status: 'sent' }
  | { status: 'failed' }
  | { status: 'throttled'; retryAfterSec: number; daily?: true };

export interface EmailVerificationDeps {
  db: PrismaClient;
  config: Config;
  transport: MailTransport;
  mailLimiter?: RecipientLimiter | undefined;
  audit: AuditWriter;
  log: FastifyBaseLogger;
  clock: () => number;
}
export type EmailVerificationService = ReturnType<typeof createEmailVerificationService>;

export function createEmailVerificationService(deps: EmailVerificationDeps) {
  const { db, config, transport, audit, log, clock } = deps;
  const repo = unscopedAuthRepo(db);
  const counters = new BoundedTtlCache<{ count: number; until: number }>(KEY_CAP, clock);
  const used = (key: string) => counters.get(key)?.value ?? { count: 0, until: 0 };
  const bump = (key: string, windowMs: number): void => {
    const now = clock();
    const cur = counters.get(key)?.value ?? { count: 0, until: now + windowMs };
    cur.count += 1;
    counters.set(key, cur, Math.max(1, cur.until - now));
  };
  const secUntil = (ms: number) => Math.max(1, Math.ceil(ms / 1000));

  /**
   * Replaces the pending token of the user and mails the link to `to`, within the budget of the
   * user (a minute apart, 5 an hour, 10 a day). A delivery that fails costs nothing: the token is
   * taken back and neither the cooldown nor the counters move.
   */
  async function issue(
    user: { id: string; organizationId: string; login: string },
    to: string,
    ip: string,
  ): Promise<IssueResult> {
    const scoped = forOrganization(db, user.organizationId, NOOP_HOOKS);
    const nowMs = clock();
    const before = await scoped.user.findFirst({
      where: { id: user.id, email: to },
      select: { emailVerifySentAt: true },
    });
    if (!before) return { status: 'failed' };
    const wait = before.emailVerifySentAt
      ? RESEND_COOLDOWN_MS - (nowMs - before.emailVerifySentAt.getTime())
      : 0;
    const hour = used(`h:${user.id}`);
    const day = used(`d:${user.id}`);
    const waits = [
      wait,
      hour.count >= MAILS_PER_HOUR ? hour.until - nowMs : 0,
      day.count >= MAILS_PER_DAY ? day.until - nowMs : 0,
    ];
    const longest = Math.max(...waits);
    if (longest > 0) return { status: 'throttled', retryAfterSec: secUntil(longest) };
    const ceiling = deps.mailLimiter?.verificationWaitMs(user.organizationId, to) ?? 0;
    if (ceiling > 0) return { status: 'throttled', retryAfterSec: secUntil(ceiling), daily: true };

    const token = randomBytes(32).toString('base64url');
    // Only while the address is still the one the mail goes to: a parallel change wins.
    const { count } = await scoped.user.updateMany({
      where: { id: user.id, email: to },
      data: {
        emailVerifyTokenHash: hashToken(token),
        emailVerifyExpiresAt: new Date(nowMs + EMAIL_VERIFY_TTL_MS),
      },
    });
    if (count === 0) return { status: 'failed' };
    const org = await scoped.organization.findFirst({ select: { name: true, displayName: true } });
    let delivered = true;
    try {
      const clinic = org?.displayName ?? org?.name ?? '';
      const link = cabinetLink(config, 'verify-email', token);
      const mail = await customizeMail(db, config, {
        organizationId: user.organizationId,
        kind: 'email_verification',
        base: emailVerificationMail({ link, login: user.login, clinic }),
        vars: { orgName: clinic, userName: user.login, link, ttlMs: EMAIL_VERIFY_TTL_MS },
        log,
      });
      await transport.send({ to, ...mail });
    } catch (err) {
      delivered = false;
      log.error(
        { err: { message: (err as Error).message }, kind: 'email_verification' },
        'verification mail failed',
      );
    }
    if (delivered) {
      await scoped.user.updateMany({
        where: { id: user.id },
        data: { emailVerifySentAt: new Date(nowMs) },
      });
      bump(`h:${user.id}`, HOUR_MS);
      bump(`d:${user.id}`, DAY_MS);
      deps.mailLimiter?.recordVerification(user.organizationId, to);
    } else {
      await scoped.user.updateMany({
        where: { id: user.id, emailVerifyTokenHash: hashToken(token) },
        data: { emailVerifyTokenHash: null, emailVerifyExpiresAt: null },
      });
    }
    await audit.write({
      organizationId: user.organizationId,
      userId: user.id,
      actor: user.login,
      ip,
      action: 'email.verify.request',
      entity: 'account',
      entityId: user.id,
      details: { email: maskEmail(to), delivered },
    });
    return { status: delivered ? 'sent' : 'failed' };
  }

  return {
    /** After the address of `user` was set or changed: mails the confirmation link to it. */
    issue,

    /** `POST /email-verification/confirm`: one answer for every kind of bad link. */
    async confirm(token: string, ip: string): Promise<void> {
      if (!TOKEN_RE.test(token)) throw invalidLink();
      const now = new Date(clock());
      const hash = hashToken(token);
      const row = await repo.findUserByVerifyTokenHash(hash);
      if (
        !row ||
        !row.emailVerifyExpiresAt ||
        row.emailVerifyExpiresAt.getTime() <= now.getTime() ||
        row.organization.deletedAt
      ) {
        throw invalidLink();
      }
      const claimed = await forOrganization(db, row.organizationId, NOOP_HOOKS).user.updateMany({
        where: { id: row.id, emailVerifyTokenHash: hash, emailVerifyExpiresAt: { gt: now } },
        data: { emailVerifiedAt: now, emailVerifyTokenHash: null, emailVerifyExpiresAt: null },
      });
      if (claimed.count === 0) throw invalidLink();
      await audit.write({
        organizationId: row.organizationId,
        userId: row.id,
        actor: row.login,
        ip,
        action: 'email.verify.confirm',
        entity: 'account',
        entityId: row.id,
      });
    },

    /** `POST /email-verification/resend`: the signed-in user asks for the mail of their own address. */
    async resend(
      user: { id: string; organizationId: string; login: string },
      ip: string,
    ): Promise<void> {
      const scoped = forOrganization(db, user.organizationId, NOOP_HOOKS);
      const row = await scoped.user.findFirst({
        where: { id: user.id },
        select: { email: true, emailVerifiedAt: true },
      });
      if (!row || row.emailVerifiedAt) return;
      if (!row.email) {
        throw new AppError(
          409,
          'no_email',
          'У вашому обліковому записі немає пошти: попросіть власника закладу її вказати',
        );
      }
      const result = await issue(user, row.email, ip);
      if (result.status === 'throttled' && result.daily) {
        throw new AppError(
          429,
          'mail_daily_limit',
          'Добовий ліміт листів закладу або цієї адреси вичерпано: спробуйте пізніше',
          { retryAfterSec: result.retryAfterSec },
        );
      }
      if (result.status === 'throttled') {
        throw new AppError(429, 'too_soon', 'Лист уже надіслано: зачекайте й спробуйте ще', {
          retryAfterSec: result.retryAfterSec,
        });
      }
      if (result.status === 'failed') {
        throw new PublicAppError(
          502,
          'mail_failed',
          'Не вдалося надіслати лист. Спробуйте пізніше',
        );
      }
    },
  };
}
