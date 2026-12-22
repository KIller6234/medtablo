// Wiring of the alerts service into the app (task 6.1, ADR 0013; provider and limits: ADR 0015).
import type { FastifyInstance } from 'fastify';
import type { AuditWriter } from '../audit/index.js';
import type { Config } from '../config.js';
import type { PrismaClient } from '../db.js';
import { createRequestBudget, type RequestBudget } from './budget.js';
import { createAlertsService, type AlertsService } from './service.js';
import { createPrismaAlertStateStore } from './state-store.js';
import { resolveAlertsToken } from '../platform/settings/consumers.js';
import type { PlatformSettings } from '../platform/settings/store.js';
import { createAlertsClient, type AlertsClient } from './upstream.js';

/** One client per key: a change of the key makes a new client at the next request, nothing else does. */
export function tokenClientSource(
  config: Pick<Config, 'alertsToken' | 'alertsApiBase'>,
  settings: Pick<PlatformSettings, 'peek'>,
): () => AlertsClient | null {
  let last: { token: string; client: AlertsClient } | null = null;
  return () => {
    const token = resolveAlertsToken(settings, config.alertsToken);
    if (!token) return null;
    if (last?.token !== token) {
      last = { token, client: createAlertsClient({ baseUrl: config.alertsApiBase, token }) };
    }
    return last.client;
  };
}

declare module 'fastify' {
  interface FastifyInstance {
    /** Air-raid alerts: poller, per-organization state, test mode (6.2-6.6 use it). */
    alerts: AlertsService;
  }
}

export interface AlertsOptions {
  /** Test seam: a client (e.g. against the local fake), or `null` for "no token". */
  client?: AlertsClient | null;
  /** Start the polling loop on `ready`. Default: everywhere except NODE_ENV=test. */
  autoStart?: boolean;
  intervalMs?: number;
  holdMaxMs?: number;
  firstDelayMs?: number;
  /**
   * Keep the alert state in the database (R2.2, ADR 0039). Default: everywhere except NODE_ENV=test
   * (the tests share one database; the ones about this feature switch it on).
   */
  persistState?: boolean;
  /** Test seams of the restore (age of the stored state, trust window, write interval). */
  restore?: { maxAgeMs?: number; trustMs?: number; confirmEveryMs?: number };
  /** Test seam: the request governor (the default 2/min would block a test that cycles quickly). */
  budget?: RequestBudget;
}

export function registerAlerts(
  app: FastifyInstance,
  deps: {
    config: Config;
    db: PrismaClient;
    audit: AuditWriter;
    options?: AlertsOptions;
    /** СА-12 (ADR 0048): a key set in the superadmin wins over UKRAINEALARM_TOKEN. */
    settings?: Pick<PlatformSettings, 'peek'> & Partial<Pick<PlatformSettings, 'onChange'>>;
  },
): AlertsService {
  const { config, db, audit } = deps;
  const o = deps.options ?? {};
  const client =
    o.client !== undefined
      ? o.client
      : deps.settings
        ? tokenClientSource(config, deps.settings)
        : config.alertsToken
          ? createAlertsClient({ baseUrl: config.alertsApiBase, token: config.alertsToken })
          : null;
  if (config.alertsTokenMalformed) {
    // The value is never printed.
    app.log.warn('UKRAINEALARM_TOKEN is set but is not a valid key (ignored): alerts are disabled');
  }
  if (config.legacyAlertsTokenSet) {
    app.log.warn(
      'ALERTS_TOKEN is no longer used (alert source is Ukraine Alarm): set UKRAINEALARM_TOKEN',
    );
  }
  if (config.alertsLimitsClamped) {
    app.log.warn(
      { intervalSec: config.alertsPollIntervalSec, maxReqPerMin: config.alertsMaxReqPerMin },
      'alerts: UKRAINEALARM_POLL_INTERVAL_SEC / UKRAINEALARM_MAX_REQ_PER_MIN out of range, clamped',
    );
  }
  const service = createAlertsService({
    db,
    client,
    // `changes` is registered before this runs (app.ts order): writers without a request touch.
    changes: app.changes,
    audit,
    log: app.log,
    intervalMs: o.intervalMs ?? config.alertsPollIntervalSec * 1000,
    promoteOblast: config.alertsPromoteOblast,
    ...(o.holdMaxMs ? { holdMaxMs: o.holdMaxMs } : {}),
    // R2.2: the last known alert survives a restart (the table is shared by all clinics of a region).
    stateStore:
      (o.persistState ?? config.nodeEnv !== 'test') ? createPrismaAlertStateStore(db) : null,
    ...(o.restore ? { restore: o.restore } : {}),
    // One governor for the whole process: every provider request passes it.
    budget: o.budget ?? createRequestBudget({ max: config.alertsMaxReqPerMin }),
  });
  app.decorate('alerts', service);
  // СА-12: a key changed in the superadmin is polled with at once.
  if (deps.settings?.onChange && o.client === undefined) {
    const settings = deps.settings;
    let known = resolveAlertsToken(settings, config.alertsToken);
    settings.onChange?.(() => {
      const now = resolveAlertsToken(settings, config.alertsToken);
      if (now === known) return;
      known = now;
      service.tokenChanged();
    });
  }
  const autoStart = o.autoStart ?? config.nodeEnv !== 'test';
  if (autoStart) {
    app.addHook('onReady', async () => {
      await service.start(o.firstDelayMs !== undefined ? { firstDelayMs: o.firstDelayMs } : {});
    });
  }
  // Stops the timer, waits for a request in flight and for the journal rows of the last events.
  app.addHook('onClose', async () => service.stop());
  return service;
}
