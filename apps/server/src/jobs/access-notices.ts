// Letters about the end of an access (ДП-9): 14, 7 and 1 day before the last day, after the daily
// job changed the status and after the platform changed it by hand. "Once per threshold" survives
// restarts through the journal: a row is written BEFORE the mail and a second row releases it when
// the delivery failed or the shutdown cut it off, so a later run tries again. Only a hard kill in
// between loses that letter (rather than repeating it).
import { setTimeout as delay } from 'node:timers/promises';
import type { FastifyInstance } from 'fastify';
import type { Config } from '../config.js';
import type { PrismaClient } from '../db.js';
import type { Prisma } from '../generated/prisma/client.js';
import {
  accessExpiryMail,
  accessStatusMail,
  isRecipientRefused,
  MailDeliveryError,
  maskEmail,
  type MailMessage,
  type MailTransport,
} from '../mail/index.js';
import { kyivDay, nextDay, startOfKyivDay } from '../platform/clients/dates.js';
import { DEFAULT_SCHEDULE, suspensionAt } from '../platform/status/transitions.js';
import { settleWithin } from '../settle.js';
import { forOrganization, NOOP_HOOKS } from '../tenant.js';
import { withConflictRetry } from '../tx-errors.js';
import { AUTO_STATUS_ACTION } from './access-status.js';
import { createLoop } from './poller.js';

export const NOTICE_ACTION = 'entitlement.expiry_notice';
export const NOTICE_FAILED_ACTION = 'entitlement.expiry_notice_failed';
/** The server refused the address for good: the claim stays, nothing is repeated. */
export const NOTICE_REFUSED_ACTION = 'entitlement.expiry_notice_refused';
const THRESHOLDS = [1, 7, 14] as const;
const DAY_MS = 86_400_000;
/** An older automatic change is history: a first start must not write to long lapsed clients. */
const STATUS_NEWS_MS = 3 * DAY_MS;
/** Days after the last status step during which the end of an access is still news. */
const LAPSED_EXTRA_DAYS = 7;
const FAILURES_PER_DAY = 5;
const PAUSE_MS = 2_000;
const ABORT_GRACE_MS = 1_000;
const STOP_WAIT_MS = 2_000;
const RUN_AT_HOUR = 9;
const RETRY_DELAY_MS = 3_600_000;
const START_DELAY_MS = 120_000;
const BATCH = 200;
const RECIPIENTS_MAX = 5;
const LAPSED = ['past_due', 'suspended', 'closed'] as const;
type Lapsed = (typeof LAPSED)[number];
const isLapsed = (v: string): v is Lapsed => (LAPSED as readonly string[]).includes(v);

export interface AccessNoticeOptions {
  db: PrismaClient;
  transport: MailTransport;
  clock?: () => number;
  graceDays?: number;
  autoCloseAfterDays?: number | null;
  support?: { email?: string | undefined; phone?: string | undefined };
  cabinetUrl?: string | undefined;
  /** Limit the pass to these clients (tests on a shared database). */
  organizationIds?: readonly string[];
  /** Ends the pass: checked before every access and every recipient. */
  signal?: AbortSignal;
  /** Pause between two letters of a pass (the mail server limits the rate). */
  pauseMs?: number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<unknown>;
  /** How long a letter in flight may still finish after the abort. */
  abortGraceMs?: number;
  onError?: (err: unknown) => void;
  /** A notice is due and the clinic has no confirmed address. */
  onSkip?: (organizationId: string) => void;
}

export interface AccessNoticeResult {
  sent: number;
  failed: number;
  skipped: number;
  /** Something failed for a temporary reason: worth a run soon. */
  retryable: boolean;
}

const dayText = (instant: Date): string => kyivDay(instant).split('-').reverse().join('.');
const daysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);
const pause = (ms: number, signal?: AbortSignal) =>
  delay(ms, undefined, signal ? { signal } : {}).catch(() => undefined);

type Row = Prisma.EntitlementGetPayload<{
  include: { organization: { select: { name: true; displayName: true } } };
}>;
const INCLUDE = { organization: { select: { name: true, displayName: true } } } as const;

/** The notice the access is due for today, if any: the threshold before the end, or its new status. */
async function dueNotice(db: PrismaClient, row: Row, now: number): Promise<string | null> {
  const endsAt = row.endsAt!;
  if (row.status === 'trial' || row.status === 'active') {
    if (endsAt.getTime() <= now) return null;
    const left = daysBetween(kyivDay(now), kyivDay(endsAt));
    const threshold = THRESHOLDS.find((t) => left <= t);
    return threshold === undefined ? null : String(threshold);
  }
  const moves = await db.auditLog.findMany({
    where: {
      organizationId: row.organizationId,
      action: AUTO_STATUS_ACTION,
      entityId: row.id,
      createdAt: { gt: new Date(now - STATUS_NEWS_MS) },
    },
    select: { after: true },
  });
  const moved = moves.some((m) => (m.after as { status?: unknown } | null)?.status === row.status);
  return moved ? row.status : null;
}

/** The owner's confirmed address; without one, the confirmed addresses of the administrators. */
async function recipients(db: PrismaClient, organizationId: string) {
  const users = await forOrganization(db, organizationId, NOOP_HOOKS).user.findMany({
    where: {
      role: { in: ['owner', 'admin'] },
      email: { not: null },
      emailVerifiedAt: { not: null },
    },
    orderBy: { createdAt: 'asc' },
    select: { id: true, role: true, email: true },
  });
  const owners = users.filter((u) => u.role === 'owner');
  return (owners.length ? owners : users).slice(0, RECIPIENTS_MAX);
}

const journalRow = (row: Row, to: string, after: object, at: number) => ({
  actorType: 'system' as const,
  actor: 'system',
  organizationId: row.organizationId,
  entity: 'entitlement',
  entityId: row.id,
  after: { ...after, productCode: row.productCode, email: maskEmail(to) },
  createdAt: new Date(at),
});

const mailCommon = (row: Row, o: AccessNoticeOptions) => ({
  clinic: row.organization.displayName ?? row.organization.name,
  endsOn: row.endsAt ? dayText(row.endsAt) : '',
  suspendsOn: row.endsAt
    ? dayText(suspensionAt(row.endsAt, o.graceDays ?? DEFAULT_SCHEDULE.graceDays))
    : '',
  support: o.support,
  cabinetUrl: o.cabinetUrl,
});

/** `aborted`: the shutdown did not wait any longer for this letter. */
async function sendOrAbort(o: AccessNoticeOptions, mail: MailMessage): Promise<'sent' | 'aborted'> {
  const sending = o.transport.send(mail).then(() => 'sent' as const);
  const { signal } = o;
  if (!signal) return sending;
  sending.catch(() => undefined); // observed by the race, or too late to matter
  const over = new AbortController();
  const aborted = new Promise<'aborted'>((resolve) => {
    const onAbort = () => {
      const grace = setTimeout(() => resolve('aborted'), o.abortGraceMs ?? ABORT_GRACE_MS);
      over.signal.addEventListener('abort', () => clearTimeout(grace));
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true, signal: over.signal });
  });
  try {
    return await Promise.race([sending, aborted]);
  } finally {
    over.abort();
  }
}

export async function runAccessNoticeJob(o: AccessNoticeOptions): Promise<AccessNoticeResult> {
  const { db, clock = Date.now, pauseMs = PAUSE_MS, sleep = pause } = o;
  const now = clock();
  const result: AccessNoticeResult = { sent: 0, failed: 0, skipped: 0, retryable: false };
  let attempted = false;
  let halted = false;
  const stopping = () => halted || (o.signal?.aborted ?? false);

  async function deliver(row: Row, notice: string, userId: string, to: string): Promise<void> {
    const endsAt = row.endsAt!;
    const key = { notice, endsAt: endsAt.toISOString(), userId };
    const journal = journalRow(row, to, key, now);
    // Returns false when the letter went out already or failed too often today.
    const claim = () =>
      withConflictRetry(() =>
        db.$transaction(
          async (tx) => {
            const rows = await tx.auditLog.findMany({
              where: {
                organizationId: row.organizationId,
                entityId: row.id,
                action: { in: [NOTICE_ACTION, NOTICE_FAILED_ACTION] },
              },
              select: { action: true, after: true, createdAt: true },
            });
            let held = 0;
            let failures = 0;
            for (const r of rows) {
              const a = r.after as (Partial<typeof key> & { manual?: boolean }) | null;
              if (a?.manual || a?.notice !== notice) continue;
              if (a.endsAt !== key.endsAt || a.userId !== userId) continue;
              if (r.action === NOTICE_ACTION) held += 1;
              else {
                held -= 1;
                if (r.createdAt.getTime() > now - DAY_MS) failures += 1;
              }
            }
            if (held > 0 || failures >= FAILURES_PER_DAY) return false;
            await tx.auditLog.create({ data: { ...journal, action: NOTICE_ACTION } });
            return true;
          },
          { isolationLevel: 'Serializable' },
        ),
      );
    const release = () =>
      db.auditLog.create({ data: { ...journal, action: NOTICE_FAILED_ACTION } });

    if (attempted && pauseMs > 0) await sleep(pauseMs, o.signal);
    if (stopping() || !(await claim())) return;
    if (stopping()) {
      await release();
      return;
    }
    attempted = true;
    const common = mailCommon(row, o);
    const mail = isLapsed(notice)
      ? accessStatusMail({ ...common, status: notice, ended: endsAt.getTime() < now })
      : accessExpiryMail({ ...common, daysLeft: daysBetween(kyivDay(now), kyivDay(endsAt)) });
    try {
      // No `retry`: this job repeats by itself, and the journal must know the outcome.
      if ((await sendOrAbort(o, { to, ...mail })) === 'aborted') await release();
      else result.sent += 1;
    } catch (err) {
      result.failed += 1;
      o.onError?.(err);
      const failure = err instanceof MailDeliveryError ? err : null;
      if (failure && isRecipientRefused(failure)) {
        await db.auditLog.create({ data: { ...journal, action: NOTICE_REFUSED_ACTION } });
        return;
      }
      if (!failure || failure.transient) result.retryable = true;
      // A 4xx asks to come later; a final refusal of anything but this recipient (sender, message,
      // quota, sign-in) is ours to fix. Either way the next letters would fail too: end the pass.
      // Another answer to this recipient's address says nothing about the others.
      if (
        failure &&
        (failure.transient ? failure.responseCode !== undefined : failure.command !== 'RCPT TO')
      ) {
        halted = true;
      }
      await release();
    }
  }

  const steps = Math.max(o.graceDays ?? DEFAULT_SCHEDULE.graceDays, o.autoCloseAfterDays ?? 0);
  const oldest = new Date(now - (steps + LAPSED_EXTRA_DAYS) * DAY_MS);
  let cursor: string | undefined;
  for (;;) {
    const page: Row[] = await db.entitlement.findMany({
      where: {
        kind: 'subscription',
        endsAt: { gt: oldest, lt: new Date(now + 16 * DAY_MS) },
        organization: { deletedAt: null },
        ...(o.organizationIds ? { organizationId: { in: [...o.organizationIds] } } : {}),
      },
      include: INCLUDE,
      orderBy: { id: 'asc' },
      take: BATCH,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    for (const row of page) {
      if (stopping()) return result;
      try {
        const notice = await dueNotice(db, row, now);
        if (!notice) continue;
        // A newer access of the same product that goes on: the end of this one is no news.
        const goesOn = await db.entitlement.count({
          where: {
            organizationId: row.organizationId,
            productCode: row.productCode,
            id: { not: row.id },
            status: { in: ['trial', 'active'] },
            OR: [{ endsAt: null }, { endsAt: { gt: row.endsAt! } }],
          },
        });
        if (goesOn > 0) continue;
        const users = await recipients(db, row.organizationId);
        if (users.length === 0) {
          result.skipped += 1;
          o.onSkip?.(row.organizationId);
        }
        for (const user of users) {
          if (stopping()) return result;
          await deliver(row, notice, user.id, user.email!);
        }
      } catch (err) {
        result.failed += 1;
        result.retryable = true;
        o.onError?.(err);
      }
    }
    if (page.length < BATCH) return result;
    cursor = page[page.length - 1]!.id;
  }
}

/**
 * A status the platform set by hand (past_due, suspended, closed): one letter at once. A temporary
 * failure is repeated by the mail queue while the access keeps that status.
 */
async function sendStatusNotice(
  o: AccessNoticeOptions,
  organizationId: string,
  entitlementId: string,
): Promise<void> {
  const { db, clock = Date.now } = o;
  const row = await db.entitlement.findFirst({
    where: { id: entitlementId, organizationId, organization: { deletedAt: null } },
    include: INCLUDE,
  });
  if (!row || !isLapsed(row.status)) return;
  const status = row.status;
  const users = await recipients(db, organizationId);
  if (users.length === 0) o.onSkip?.(organizationId);
  const now = clock();
  const mail = accessStatusMail({
    ...mailCommon(row, o),
    status,
    ended: row.endsAt !== null && row.endsAt.getTime() < now,
  });
  for (const user of users) {
    const to = user.email!;
    const after = { notice: status, manual: true, userId: user.id };
    let action = NOTICE_ACTION;
    try {
      await o.transport.send({
        to,
        ...mail,
        retry: {
          key: `access:${entitlementId}:${user.id}`,
          stillWanted: async () =>
            (await db.entitlement.count({
              where: { id: entitlementId, organizationId, status },
            })) > 0,
        },
      });
    } catch (err) {
      action = NOTICE_FAILED_ACTION;
      o.onError?.(err);
    }
    await db.auditLog.create({ data: { ...journalRow(row, to, after, now), action } });
  }
}

export interface AccessNotifier {
  /** After a committed change of the status by the platform. Never blocks or fails the request. */
  statusChanged(organizationId: string, entitlementId: string): void;
  /** Resolves when the letters in flight are over. */
  idle(): Promise<void>;
}

export function createAccessNotifier(o: AccessNoticeOptions): AccessNotifier {
  const pending = new Set<Promise<void>>();
  return {
    statusChanged(organizationId, entitlementId) {
      const work = sendStatusNotice(o, organizationId, entitlementId).catch((err: unknown) =>
        o.onError?.(err),
      );
      pending.add(work);
      void work.finally(() => pending.delete(work));
    },
    async idle() {
      while (pending.size > 0) await Promise.allSettled([...pending]);
    },
  };
}

/** Milliseconds until the next 09:00 on the wall clock of Kyiv (strictly later than now). */
export function msUntilNoticeRun(now: number): number {
  const hourOf = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Europe/Kyiv',
    hourCycle: 'h23',
    hour: 'numeric',
  });
  const at = (day: string) => {
    const guess = startOfKyivDay(day).getTime() + RUN_AT_HOUR * 3_600_000;
    // On the two days of a clock change midnight + 9 h is 08:00 or 10:00.
    return guess - (Number(hourOf.format(guess)) - RUN_AT_HOUR) * 3_600_000;
  };
  const today = at(kyivDay(now));
  return (today > now ? today : at(nextDay(kyivDay(now)))) - now;
}

/**
 * The daily run (09:00 Kyiv and shortly after a start) and the letters of a manual change. Both are
 * off in production without SMTP (every letter would only fill the journal with failures); the
 * daily run is off in tests too.
 */
export function registerAccessNotices(
  app: FastifyInstance,
  deps: {
    config: Config;
    /** Asked at every run and letter (the mail may be set while the server runs); default: SMTP_*. */
    smtpAvailable?: () => boolean;
    run?: typeof runAccessNoticeJob;
  } & Omit<AccessNoticeOptions, 'onError' | 'onSkip' | 'organizationIds' | 'signal'>,
): AccessNotifier {
  const { config, run = runAccessNoticeJob, smtpAvailable, ...rest } = deps;
  // Production without any SMTP: every letter would only fill the journal with failures.
  const canSend = () =>
    !config.isProduction || (smtpAvailable ?? (() => config.smtp !== undefined))();
  const stop = new AbortController();
  const options: AccessNoticeOptions = {
    ...rest,
    signal: stop.signal,
    onError: (err) =>
      app.log.error(
        { err: err instanceof MailDeliveryError ? err.message : (err as Error).name },
        'access notice failed',
      ),
    onSkip: (organizationId) =>
      app.log.warn({ organizationId }, 'access notice: no confirmed address in the clinic'),
  };
  const clock = options.clock ?? Date.now;
  // A letter of a manual change is not cut by the signal: the close below waits a bounded time.
  const inner = createAccessNotifier(options);
  const notifier: AccessNotifier = {
    statusChanged: (organizationId, entitlementId) => {
      if (canSend()) inner.statusChanged(organizationId, entitlementId);
    },
    idle: () => inner.idle(),
  };
  const loop =
    config.nodeEnv === 'test'
      ? null
      : createLoop({
          firstDelayMs: START_DELAY_MS,
          minDelayMs: 1_000,
          onCrash: (err) =>
            app.log.error({ err: (err as Error).name }, 'access notice job crashed'),
          run: async () => {
            if (!canSend()) return msUntilNoticeRun(clock());
            const result = await run(options);
            if (result.sent || result.failed || result.skipped) {
              app.log.info(result, 'access notice job');
            }
            return result.retryable ? RETRY_DELAY_MS : msUntilNoticeRun(clock());
          },
        });
  if (loop) app.addHook('onReady', async () => loop.start());
  // Before the server closes its connections: the pass must learn of the shutdown at once.
  app.addHook('preClose', async () => stop.abort());
  app.addHook('onClose', async () => {
    stop.abort();
    await settleWithin(Promise.all([loop?.stop(), notifier.idle()]), STOP_WAIT_MS);
  });
  return notifier;
}
