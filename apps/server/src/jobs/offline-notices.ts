// Letters to the cabinet about a screen that has been offline for long (КК-5, ADR 0046). One letter
// per clinic per pass lists every screen that just went quiet, one more lists the screens that are
// back. "Once per episode" survives restarts through ScreenOfflineNotice: the claim is written BEFORE
// the mail and released again when no recipient could be reached (3 tries), so only a hard kill in
// between loses a letter (rather than repeating it). Mail only: Telegram waits for СА-12.
import type { FastifyInstance } from 'fastify';
import type { Config } from '../config.js';
import type { PrismaClient } from '../db.js';
import {
  MailDeliveryError,
  offlineScreensMail,
  onlineScreensMail,
  type MailMessage,
  type MailTransport,
  type ScreenLine,
} from '../mail/index.js';
import { CLIENT_PRODUCT, type createEntitlements } from '../platform/entitlements/index.js';
import { isUniqueViolation } from '../tx-errors.js';
import { settleWithin } from '../settle.js';
import { forOrganization, NOOP_HOOKS } from '../tenant.js';
import { createLoop } from './poller.js';

const MIN_MS = 60_000;
const HOUR_MS = 3_600_000;
/** A screen quiet for longer than this is a lost device, not news (also keeps a first start quiet). */
export const NOTICE_WINDOW_MS = 24 * HOUR_MS;
export const LETTERS_PER_HOUR = 6;
const MAX_FAILURES = 3;
const RECIPIENTS_MAX = 10;
const INTERVAL_MS = 60_000;
const START_DELAY_MS = 20_000;
const STOP_WAIT_MS = 2_000;
/** Time one clinic may take in a pass (a hung mail server must not stall the other clinics). */
export const CLINIC_BUDGET_MS = 45_000;
/** Time the whole pass may take; the rest waits for the next minute. */
export const PASS_BUDGET_MS = 5 * 60_000;
const WORKING = new Set(['trial', 'active', 'past_due']);

export interface OfflineNoticeOptions {
  db: PrismaClient;
  transport: MailTransport;
  entitlements: Pick<ReturnType<typeof createEntitlements>, 'state'>;
  clock?: () => number;
  cabinetUrl?: string | undefined;
  /** Limit the pass to these clinics (tests on a shared database). */
  organizationIds?: readonly string[];
  signal?: AbortSignal;
  lettersPerHour?: number;
  /** Real-time budgets (tests shorten them). */
  clinicBudgetMs?: number;
  passBudgetMs?: number;
  onError?: (err: unknown) => void;
  /** A letter is due and the clinic has no confirmed address. */
  onSkip?: (organizationId: string) => void;
}

export interface OfflineNoticeResult {
  /** Screens named in offline letters. */
  offline: number;
  /** Screens named in "online again" letters. */
  online: number;
  failed: number;
  /** Clinics skipped by the hourly cap. */
  limited: number;
}

/** True when the clinic's boards work (not closed or suspended, and the access has begun). */
async function boardsWork(
  o: OfflineNoticeOptions,
  organizationId: string,
  now: number,
): Promise<boolean> {
  const state = await o.entitlements.state(organizationId, CLIENT_PRODUCT);
  if (state.status === 'none') return true;
  if (!WORKING.has(state.status)) return false;
  return state.startsAt === null || state.startsAt.getTime() <= now;
}

/** The chosen users with a confirmed address; else the owners; else the administrators. */
async function recipients(
  scoped: ReturnType<typeof forOrganization>,
  chosen: readonly string[],
): Promise<string[]> {
  const verified = { email: { not: null }, emailVerifiedAt: { not: null } } as const;
  const pick = (rows: { email: string | null }[]) => [
    ...new Set(rows.flatMap((r) => (r.email ? [r.email] : []))),
  ];
  if (chosen.length > 0) {
    const rows = await scoped.user.findMany({
      where: { id: { in: [...chosen] }, ...verified },
      select: { email: true },
    });
    if (rows.length > 0) return pick(rows).slice(0, RECIPIENTS_MAX);
  }
  for (const role of ['owner', 'admin'] as const) {
    const rows = await scoped.user.findMany({
      where: { role, ...verified },
      orderBy: { createdAt: 'asc' },
      select: { email: true },
      take: RECIPIENTS_MAX,
    });
    if (rows.length > 0) return pick(rows);
  }
  return [];
}

type Scoped = ReturnType<typeof forOrganization>;

/** `mail` with a time limit: a hung connection is a temporary failure, not an endless wait. */
async function sendWithin(transport: MailTransport, mail: MailMessage, ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new MailDeliveryError('ETIMEDOUT')), ms);
  });
  const sending = transport.send(mail);
  sending.catch(() => undefined); // observed by the race, or too late to matter
  try {
    await Promise.race([sending, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Takes the offline letter of one screen for this episode. Conditional, so two runs (two instances)
 * cannot both win: an existing row is updated only while it is still unclaimed for this episode, a
 * missing one is created and a unique violation means the other run created it first.
 */
async function claimOffline(
  scoped: Scoped,
  p: { id: string; seen: Date; failures: number },
  claimedAt: Date,
): Promise<boolean> {
  const data = {
    episodeSeenAt: p.seen,
    offlineSentAt: claimedAt,
    recoverySentAt: null,
    failures: p.failures,
  };
  const won = await scoped.screenOfflineNotice.updateMany({
    where: {
      screenId: p.id,
      OR: [
        { episodeSeenAt: { not: p.seen } },
        { episodeSeenAt: p.seen, offlineSentAt: null, failures: { lt: MAX_FAILURES } },
      ],
    },
    data,
  });
  if (won.count === 1) return true;
  if ((await scoped.screenOfflineNotice.count({ where: { screenId: p.id } })) > 0) return false;
  try {
    // organizationId is added by the tenant client.
    await scoped.screenOfflineNotice.create({ data: { screenId: p.id, ...data } as never });
    return true;
  } catch (err) {
    if (isUniqueViolation(err)) return false;
    throw err;
  }
}

export async function runOfflineNoticeJob(o: OfflineNoticeOptions): Promise<OfflineNoticeResult> {
  const { db, clock = Date.now } = o;
  const cap = o.lettersPerHour ?? LETTERS_PER_HOUR;
  const now = clock();
  const result: OfflineNoticeResult = { offline: 0, online: 0, failed: 0, limited: 0 };
  const stopping = () => o.signal?.aborted ?? false;
  const passEnds = Date.now() + (o.passBudgetMs ?? PASS_BUDGET_MS);

  // UNSCOPED read on purpose (like queue/unscoped.ts): one process-wide job has to see every clinic
  // that switched the letters on. Everything else below goes through forOrganization().
  const clinics = await db.offlineNotifySettings.findMany({
    where: {
      enabled: true,
      organization: { deletedAt: null },
      ...(o.organizationIds ? { organizationId: { in: [...o.organizationIds] } } : {}),
    },
    select: {
      organizationId: true,
      thresholdMin: true,
      recipientIds: true,
      organization: { select: { name: true, displayName: true } },
    },
    orderBy: { organizationId: 'asc' },
  });

  for (const clinic of clinics) {
    if (stopping() || Date.now() >= passEnds) return result;
    const organizationId = clinic.organizationId;
    const clinicEnds = Date.now() + (o.clinicBudgetMs ?? CLINIC_BUDGET_MS);
    try {
      if (!(await boardsWork(o, organizationId, now))) continue;
      const scoped = forOrganization(db, organizationId, NOOP_HOOKS);
      const threshold = clinic.thresholdMin * MIN_MS;

      const screens = await scoped.screen.findMany({
        where: { tokenHash: { not: null }, lastSeenAt: { not: null } },
        select: { id: true, name: true, lastSeenAt: true },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
      });
      if (screens.length === 0) continue;
      const notices = await scoped.screenOfflineNotice.findMany({
        where: { screenId: { in: screens.map((s) => s.id) } },
      });
      const noticeOf = new Map(notices.map((n) => [n.screenId, n]));

      const pendingOffline: { id: string; line: ScreenLine; seen: Date; failures: number }[] = [];
      const pendingOnline: { id: string; line: ScreenLine }[] = [];
      const silentOnline: string[] = [];
      for (const s of screens) {
        const seen = s.lastSeenAt!;
        const age = now - seen.getTime();
        const notice = noticeOf.get(s.id);
        if (age > threshold) {
          if (age > NOTICE_WINDOW_MS) continue;
          const sameEpisode = notice?.episodeSeenAt.getTime() === seen.getTime();
          if (sameEpisode && (notice.offlineSentAt !== null || notice.failures >= MAX_FAILURES)) {
            continue;
          }
          pendingOffline.push({
            id: s.id,
            line: { name: s.name, minutes: Math.round(age / MIN_MS) },
            seen,
            failures: sameEpisode ? notice.failures : 0,
          });
        } else if (
          notice?.offlineSentAt != null &&
          notice.recoverySentAt === null &&
          seen.getTime() > notice.episodeSeenAt.getTime()
        ) {
          // The offline letter is old news by now: the screen is quietly marked as recovered.
          if (now - notice.offlineSentAt.getTime() > NOTICE_WINDOW_MS) silentOnline.push(s.id);
          else pendingOnline.push({ id: s.id, line: { name: s.name } });
        }
      }
      if (silentOnline.length > 0) {
        await scoped.screenOfflineNotice.updateMany({
          where: { screenId: { in: silentOnline }, recoverySentAt: null },
          data: { recoverySentAt: new Date(now) },
        });
      }
      if (pendingOffline.length === 0 && pendingOnline.length === 0) continue;

      const lettersLastHour = async (): Promise<number> => {
        const since = new Date(now - HOUR_MS);
        const rows = await scoped.screenOfflineNotice.findMany({
          where: { OR: [{ offlineSentAt: { gte: since } }, { recoverySentAt: { gte: since } }] },
          select: { offlineSentAt: true, recoverySentAt: true },
        });
        const stamps = new Set<number>();
        for (const r of rows) {
          for (const t of [r.offlineSentAt, r.recoverySentAt]) {
            if (t && t.getTime() >= since.getTime()) stamps.add(t.getTime());
          }
        }
        return stamps.size;
      };
      if ((await lettersLastHour()) >= cap) {
        result.limited += 1;
        continue;
      }

      const to = await recipients(scoped, clinic.recipientIds);
      if (to.length === 0) {
        o.onSkip?.(organizationId);
        continue;
      }
      const settings = await scoped.settings.findFirst({ select: { langRotation: true } });
      const langs = (settings?.langRotation as { langs?: unknown } | null)?.langs;
      const en = Array.isArray(langs) && langs[0] === 'en';
      const clinicName = clinic.organization.displayName ?? clinic.organization.name;
      const common = { clinic: clinicName, en, cabinetUrl: o.cabinetUrl };

      /**
       * True when at least one recipient got the letter. The first temporary failure (a hung or
       * unreachable server) ends the clinic's turn: the other recipients would fail the same way.
       */
      const deliver = async (mail: Omit<MailMessage, 'to'>): Promise<boolean> => {
        let delivered = false;
        for (const address of to) {
          const left = clinicEnds - Date.now();
          if (stopping() || left <= 0) break;
          try {
            await sendWithin(o.transport, { to: address, ...mail }, left);
            delivered = true;
          } catch (err) {
            result.failed += 1;
            o.onError?.(err);
            const refusedForGood = err instanceof MailDeliveryError && !err.transient;
            if (!refusedForGood) break;
          }
        }
        return delivered;
      };

      if (pendingOnline.length > 0 && !stopping()) {
        // Conditional claims, one per screen: a parallel run that got there first wins the screen.
        const claimed: typeof pendingOnline = [];
        for (const p of pendingOnline) {
          const won = await scoped.screenOfflineNotice.updateMany({
            where: { screenId: p.id, recoverySentAt: null },
            // +1 ms: the two letters of one pass are two letters for the hourly count.
            data: { recoverySentAt: new Date(now + 1) },
          });
          if (won.count === 1) claimed.push(p);
        }
        // Best effort: a lost "online again" letter is not repeated (the outage letter was the one that
        // mattered), unless the shutdown cut it off before anything left.
        if (claimed.length > 0) {
          const sent = await deliver(
            onlineScreensMail({ ...common, screens: claimed.map((p) => p.line) }),
          );
          if (sent) result.online += claimed.length;
          else if (stopping()) {
            await scoped.screenOfflineNotice.updateMany({
              where: {
                screenId: { in: claimed.map((p) => p.id) },
                recoverySentAt: new Date(now + 1),
              },
              data: { recoverySentAt: null },
            });
          }
        }
      }

      if (pendingOffline.length > 0 && !stopping()) {
        if (pendingOnline.length > 0 && (await lettersLastHour()) >= cap) {
          result.limited += 1;
          continue;
        }
        const claimedAt = new Date(now);
        const claimed: typeof pendingOffline = [];
        for (const p of pendingOffline) {
          if (await claimOffline(scoped, p, claimedAt)) claimed.push(p);
        }
        if (claimed.length === 0) continue;
        const sent = await deliver(
          offlineScreensMail({ ...common, screens: claimed.map((p) => p.line) }),
        );
        if (sent) result.offline += claimed.length;
        else {
          // Nobody was reached: release the claim. A failed delivery counts (3 tries per episode);
          // a shutdown does not.
          const aborted = stopping();
          for (const p of claimed) {
            await scoped.screenOfflineNotice.updateMany({
              where: { screenId: p.id, offlineSentAt: claimedAt },
              data: { offlineSentAt: null, failures: aborted ? p.failures : p.failures + 1 },
            });
          }
        }
      }
    } catch (err) {
      result.failed += 1;
      o.onError?.(err);
    }
  }
  return result;
}

/** The loop, once a minute. Off in production without SMTP (a letter would only fail) and in tests. */
export function registerOfflineNotices(
  app: FastifyInstance,
  deps: {
    config: Config;
    /** Asked at every run (the mail may be set while the server runs); default: SMTP_*. */
    smtpAvailable?: () => boolean;
    run?: typeof runOfflineNoticeJob;
  } & Omit<OfflineNoticeOptions, 'onError' | 'onSkip' | 'organizationIds' | 'signal'>,
): void {
  const { config, run = runOfflineNoticeJob, smtpAvailable, ...rest } = deps;
  if (config.nodeEnv === 'test') return;
  const canSend = () =>
    !config.isProduction || (smtpAvailable ?? (() => config.smtp !== undefined))();
  const stop = new AbortController();
  const options: OfflineNoticeOptions = {
    ...rest,
    signal: stop.signal,
    onError: (err) =>
      app.log.error(
        { err: err instanceof MailDeliveryError ? err.message : (err as Error).name },
        'offline notice failed',
      ),
    onSkip: (organizationId) =>
      app.log.warn({ organizationId }, 'offline notice: no confirmed address in the clinic'),
  };
  const loop = createLoop({
    firstDelayMs: START_DELAY_MS,
    minDelayMs: 1_000,
    onCrash: (err) => app.log.error({ err: (err as Error).name }, 'offline notice job crashed'),
    run: async () => {
      if (!canSend()) return INTERVAL_MS;
      const result = await run(options);
      if (result.offline || result.online || result.failed || result.limited) {
        app.log.info(result, 'offline notice job');
      }
      return INTERVAL_MS;
    },
  });
  app.addHook('onReady', async () => loop.start());
  app.addHook('preClose', async () => stop.abort());
  app.addHook('onClose', async () => {
    stop.abort();
    await settleWithin(loop.stop(), STOP_WAIT_MS);
  });
}
