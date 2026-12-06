// Wiring of the alerts service into the app (task 6.1, ADR 0013).
import type { FastifyInstance } from 'fastify';
import type { AuditWriter } from '../audit/index.js';
import type { Config } from '../config.js';
import type { PrismaClient } from '../db.js';
import type { RequestBudget } from './budget.js';
import { createAlertsService, type AlertsService } from './service.js';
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
  /** Test seam: the request budget (the default 8/min would block a test that cycles quickly). */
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
    app.log.warn('ALERTS_TOKEN is set but is not a valid token (ignored): alerts are disabled');
  }
  const service = createAlertsService({
    db,
    client,
    // `changes` is registered before this runs (app.ts order): writers without a request touch.
    changes: app.changes,
    audit,
    log: app.log,
    ...(o.intervalMs ? { intervalMs: o.intervalMs } : {}),
    ...(o.holdMaxMs ? { holdMaxMs: o.holdMaxMs } : {}),
    ...(o.budget ? { budget: o.budget } : {}),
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
