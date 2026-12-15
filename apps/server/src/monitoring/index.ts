// Wiring of the monitoring into the app (ADR 0024).
import type { FastifyInstance } from 'fastify';
import type { AlertsHealth } from '../alerts/service.js';
import type { Config } from '../config.js';
import type { PrismaClient } from '../db.js';
import type { JobHealth } from '../jobs/access-status.js';
import { createNotificationCenter, createNotifier, type Notifier } from '../notify/index.js';
import type { DbCheck } from '../routes/health.js';
import { createHostChecks, type HostChecksFs } from './host-checks.js';
import { createMonitoring, createMonitoringLoop, type Monitoring } from './monitor.js';

declare module 'fastify' {
  interface FastifyInstance {
    /** Snapshot of the platform state and the notification rules (СА-7). */
    monitoring: Monitoring;
  }
}

export interface MonitoringOptions {
  /** A notifier instead of the configured one (tests). */
  notifier?: Notifier;
  /** Start the periodic evaluation on `ready`. Default: everywhere except NODE_ENV=test. */
  autoStart?: boolean;
  firstDelayMs?: number;
  /** Telegram transport seams (tests). */
  fetch?: typeof fetch;
  timeoutMs?: number;
  /** File-system seam of the host checks (tests). */
  hostFs?: HostChecksFs;
}

export function registerMonitoring(
  app: FastifyInstance,
  deps: {
    config: Config;
    db: PrismaClient;
    checkDb: DbCheck;
    dbTimeoutMs: number;
    accessJob: () => JobHealth;
    alerts: () => AlertsHealth;
    clock: () => number;
    options?: MonitoringOptions;
  },
): Monitoring {
  const { config } = deps;
  const h = config.hostMonitor;
  const o = deps.options ?? {};
  if (config.telegramIncomplete) {
    // Names only, never a value.
    app.log.warn(
      'TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID must be set together: Telegram notifications are off',
    );
  }
  const notifier =
    o.notifier ??
    createNotifier(config, app.log, {
      ...(o.fetch ? { fetch: o.fetch } : {}),
      ...(o.timeoutMs ? { timeoutMs: o.timeoutMs } : {}),
    });
  const center = createNotificationCenter({
    notifier,
    log: app.log,
    clock: deps.clock,
    dedupMs: config.notifyDedupMs,
  });
  const monitoring = createMonitoring({
    db: deps.db,
    checkDb: deps.checkDb,
    dbTimeoutMs: deps.dbTimeoutMs,
    accessJob: deps.accessJob,
    alerts: deps.alerts,
    center,
    clock: deps.clock,
    log: app.log,
    host: createHostChecks({
      diskPaths: [h.diskPath, config.apkStorageDir, h.backupDir].filter((p): p is string => !!p),
      backupDir: h.backupDir,
      minFreePercent: h.minFreePercent,
      minFreeGb: h.minFreeGb,
      backupMaxAgeHours: h.backupMaxAgeHours,
      startedAt: deps.clock(),
      clock: deps.clock,
      ...(o.hostFs ? { fs: o.hostFs } : {}),
    }),
  });
  app.decorate('monitoring', monitoring);
  if (o.autoStart ?? config.nodeEnv !== 'test') {
    const loop = createMonitoringLoop(monitoring, app.log, o.firstDelayMs);
    app.addHook('onReady', async () => loop.start());
    app.addHook('onClose', async () => loop.stop());
  }
  return monitoring;
}
