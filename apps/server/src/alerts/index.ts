// Wiring of the alerts service into the app (task 6.1, ADR 0013; provider and limits: ADR 0015).
import type { FastifyInstance } from 'fastify';
import type { AuditWriter } from '../audit/index.js';
import type { Config } from '../config.js';
import type { PrismaClient } from '../db.js';
import { createRequestBudget, type RequestBudget } from './budget.js';
import { createAlertsService, type AlertsService } from './service.js';
import { createPrismaAlertStateStore } from './state-store.js';
import { createAlertsClient, type AlertsClient } from './upstream.js';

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
  deps: { config: Config; db: PrismaClient; audit: AuditWriter; options?: AlertsOptions },
): AlertsService {
  const { config, db, audit } = deps;
  const o = deps.options ?? {};
  const client =
    o.client !== undefined
      ? o.client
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
