// Platform monitoring (СА-7, ADR 0024): one snapshot of what the process knows about itself and the
// rules that turn it into notifications. Read-only: no write, no external request except the
// notifier. Thresholds follow the access status job (a job silent for 26 h is stale) and the screens
// list of the superadmin (a screen is offline after the flush interval plus the online window).
import { SCREEN_LIMITS } from '@medtablo/shared';
import type { AlertsHealth, AlertsStatus } from '../alerts/service.js';
import type { PrismaClient } from '../db.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { EntitlementStatus } from '../generated/prisma/enums.js';
import { createLoop } from '../jobs/poller.js';
import type { JobHealth } from '../jobs/access-status.js';
import type { NotificationCenter, NotifyLog, NotifyType } from '../notify/index.js';
import { FLUSH_INTERVAL_MS } from '../screens/liveness.js';
import { withTimeout, type DbCheck } from '../routes/health.js';
import type { BackupStatus, DiskStatus, HostChecks } from './host-checks.js';

const UNKNOWN_DISK: DiskStatus = { status: 'unknown', freePercent: null, freeGb: null };
const UNKNOWN_BACKUP: BackupStatus = { status: 'unknown', ageHours: null };
/** /api/health may be probed often; the file system is read at most this often. */
const HOST_CACHE_MS = 30_000;
/** The periodic pass (every minute) reads the host at most every 5 minutes. */
export const HOST_EVALUATE_MS = 5 * 60_000;

const LIVE: EntitlementStatus[] = ['trial', 'active', 'past_due'];
const INACTIVE: EntitlementStatus[] = ['suspended', 'closed'];

/** Offline screens are "massive" from this many AND from half of the paired ones. */
export const MASS_OFFLINE_MIN = 3;
export const MASS_OFFLINE_SHARE = 0.5;
/** A screen is offline after one flush interval (lastSeenAt is a throttled copy) plus the window. */
const OFFLINE_AFTER_MS = FLUSH_INTERVAL_MS + SCREEN_LIMITS.onlineWindowMs;
export const EVALUATE_EVERY_MS = 60_000;
/** After a restart screens need a moment to report again. */
export const FIRST_EVALUATION_DELAY_MS = 2 * 60_000;

/** `no_data` is reached after repeated failures or a stale snapshot; `degraded` is still serving. */
const ALERT_PROBLEM: ReadonlySet<AlertsStatus> = new Set(['no_data']);

export interface MonitoringSnapshot {
  time: string;
  db: 'ok' | 'down';
  accessStatusJob: JobHealth;
  alerts: {
    status: AlertsStatus;
    hasData: boolean;
    /** The poller has failed beyond the grace (the board map shows "no data"). */
    problem: boolean;
    consecutiveErrors: number;
    /** Kind of the last failure ("http", "timeout", ...), never its text. */
    lastErrorKind: string | null;
    lastSuccessAt: string | null;
    snapshotAgeSec: number | null;
  };
  /**
   * Paired screens of clients with an active access (trial, active, past_due) or no access record;
   * suspended and closed clients, and deleted ones, are not counted. Null when the database could not be read.
   */
  screens: { paired: number; online: number; offline: number } | null;
  /** Free space as percent/GB and a status word; no path. */
  disk: DiskStatus;
  /** Age of the last successful backup in hours and a status word; no path. */
  backup: BackupStatus;
  notifications: { channel: 'telegram' | 'console' | 'off' };
  problems: NotifyType[];
}

export interface MonitoringDeps {
  db: Pick<PrismaClient, 'screen'>;
  checkDb: DbCheck;
  dbTimeoutMs: number;
  accessJob: () => JobHealth;
  alerts: () => AlertsHealth;
  center: NotificationCenter;
  clock: () => number;
  log: NotifyLog;
  /** Absent = the host checks are not configured (statuses are `unknown`). */
  host?: Pick<HostChecks, 'check'>;
}

const ERROR_WORDS: Record<string, string> = {
  auth: 'ключ відхилено',
  rate_limit: 'перевищено ліміт запитів',
  upstream: 'збій сервісу тривог',
  timeout: 'час очікування вичерпано',
  network: 'немає зв’язку',
  bad_response: 'некоректна відповідь',
};
const MESSAGES: Record<NotifyType, (s: MonitoringSnapshot) => string> = {
  db_down: () => 'МедТабло: база даних недоступна.',
  access_job_stale: () =>
    'МедТабло: щоденна задача статусів доступу не відпрацювала понад 26 годин.',
  screens_offline: (s) =>
    `МедТабло: масово офлайн екрани: ${s.screens?.offline ?? 0} з ${s.screens?.paired ?? 0}.`,
  alerts_poller: (s) =>
    `МедТабло: опитування повітряних тривог не працює (помилок поспіль: ${s.alerts.consecutiveErrors}, остання: ${ERROR_WORDS[s.alerts.lastErrorKind ?? ''] ?? 'невідомо'}).`,
  disk_low: (s) =>
    `МедТабло: мало вільного місця на диску: ${fmt(s.disk.freePercent)} % (${fmt(s.disk.freeGb)} ГБ). Звільніть місце, інакше база й бекапи зупиняться.`,
  backup_stale: (s) =>
    s.backup.ageHours === null
      ? 'МедТабло: бекап бази ще жодного разу не завершився успішно.'
      : `МедТабло: останній успішний бекап бази був ${s.backup.ageHours} год тому.`,
};
const RECOVERY: Record<'disk_low' | 'backup_stale', string> = {
  disk_low: 'МедТабло: вільного місця на диску знову достатньо (відновлено).',
  backup_stale: 'МедТабло: бекап бази знову виконується (відновлено).',
};
const fmt = (n: number | null) => (n === null ? '?' : String(n));

export function createMonitoring(d: MonitoringDeps) {
  let hostCache: { at: number; value: { disk: DiskStatus; backup: BackupStatus } } | null = null;

  /** Disk and backup status, cached briefly; never throws, never carries a path. */
  async function host(
    maxAgeMs = HOST_CACHE_MS,
  ): Promise<{ disk: DiskStatus; backup: BackupStatus }> {
    const now = d.clock();
    if (hostCache && now - hostCache.at >= 0 && now - hostCache.at < maxAgeMs) {
      return hostCache.value;
    }
    let value = { disk: UNKNOWN_DISK, backup: UNKNOWN_BACKUP };
    if (d.host) {
      try {
        value = await d.host.check();
      } catch {
        d.log.warn({}, 'monitoring: host checks failed');
      }
    }
    hostCache = { at: now, value };
    return value;
  }

  async function snapshot(hostMaxAgeMs = HOST_CACHE_MS): Promise<MonitoringSnapshot> {
    const now = d.clock();
    let db: 'ok' | 'down' = 'ok';
    try {
      await withTimeout(d.checkDb, d.dbTimeoutMs);
    } catch {
      db = 'down';
    }
    let screens: MonitoringSnapshot['screens'] = null;
    if (db === 'ok') {
      try {
        const since = new Date(now - OFFLINE_AFTER_MS);
        // Only clients whose boards are meant to be on: a suspended or closed client (and one not
        // deleted) would make a switched-off hospital look like an outage. No access record = as before.
        const base = {
          tokenHash: { not: null },
          organization: {
            deletedAt: null,
            NOT: {
              AND: [
                { entitlements: { some: { status: { in: INACTIVE } } } },
                { entitlements: { none: { status: { in: LIVE } } } },
              ],
            },
          },
        } satisfies Prisma.ScreenWhereInput;
        const [paired, online] = await Promise.all([
          d.db.screen.count({ where: base }),
          d.db.screen.count({ where: { ...base, lastSeenAt: { gte: since } } }),
        ]);
        screens = { paired, online, offline: Math.max(0, paired - online) };
      } catch (err) {
        d.log.warn({ err: (err as Error).name }, 'monitoring: screens could not be counted');
      }
    }
    const hostStatus = await host(hostMaxAgeMs);
    const job = d.accessJob();
    const a = d.alerts();
    const alertsProblem = ALERT_PROBLEM.has(a.status);
    const problems: NotifyType[] = [];
    if (db === 'down') problems.push('db_down');
    if (job.enabled && job.stale) problems.push('access_job_stale');
    if (alertsProblem) problems.push('alerts_poller');
    if (
      screens &&
      screens.offline >= MASS_OFFLINE_MIN &&
      screens.offline >= screens.paired * MASS_OFFLINE_SHARE
    ) {
      problems.push('screens_offline');
    }
    if (hostStatus.disk.status === 'low') problems.push('disk_low');
    if (hostStatus.backup.status === 'stale') problems.push('backup_stale');
    return {
      time: new Date(now).toISOString(),
      db,
      accessStatusJob: job,
      alerts: {
        status: a.status,
        hasData: a.hasData,
        problem: alertsProblem,
        consecutiveErrors: a.consecutiveErrors,
        lastErrorKind: a.lastError?.kind ?? null,
        lastSuccessAt: a.lastSuccessAt,
        snapshotAgeSec: a.snapshotAgeSec,
      },
      screens,
      disk: hostStatus.disk,
      backup: hostStatus.backup,
      notifications: { channel: d.center.kind },
      problems,
    };
  }

  /** One pass: snapshot, then one message per problem (the centre dedups). Never throws. */
  async function evaluate(): Promise<MonitoringSnapshot> {
    const s = await snapshot(HOST_EVALUATE_MS);
    for (const type of s.problems) await d.center.raise(type, MESSAGES[type](s));
    // A recovery message only for the host checks, and only when the status is known to be good
    // (`unknown` is not a recovery).
    if (s.disk.status === 'ok') await d.center.resolve('disk_low', RECOVERY.disk_low);
    if (s.backup.status === 'ok') await d.center.resolve('backup_stale', RECOVERY.backup_stale);
    return s;
  }

  return { snapshot, evaluate, host };
}
export type Monitoring = ReturnType<typeof createMonitoring>;

/** The periodic evaluation. A crash of one pass never ends the loop. */
export function createMonitoringLoop(
  monitoring: Monitoring,
  log: NotifyLog,
  firstDelayMs = FIRST_EVALUATION_DELAY_MS,
) {
  return createLoop({
    firstDelayMs,
    minDelayMs: 1_000,
    onCrash: (err) => log.error({ err: (err as Error).name }, 'monitoring pass crashed'),
    run: async () => {
      await monitoring.evaluate();
      return EVALUATE_EVERY_MS;
    },
  });
}
