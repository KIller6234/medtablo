import type { FastifyPluginAsync } from 'fastify';

import type { AlertsHealth } from '../alerts/service.js';
import type { JobHealth } from '../jobs/access-status.js';

export type DbCheck = () => Promise<void>;

export function withTimeout(check: DbCheck, ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('database check timed out')), ms);
  });
  return Promise.race([check(), timeout]).finally(() => clearTimeout(timer));
}

function publicAlerts(h: AlertsHealth) {
  return { status: h.status, hasData: h.hasData, snapshotAgeSec: h.snapshotAgeSec };
}

/** GET /api/health: liveness + DB check. Exposes no versions, hosts, or error text. */
export const healthRoutes: FastifyPluginAsync<{
  checkDb: DbCheck;
  timeoutMs: number;
  accessJob?: () => JobHealth;
  alerts?: () => AlertsHealth;
}> = async (app, { checkDb, timeoutMs, accessJob, alerts }) => {
  app.get('/api/health', async (req, reply) => {
    let db: 'ok' | 'down' = 'ok';
    try {
      await withTimeout(checkDb, timeoutMs);
    } catch (err) {
      db = 'down';
      req.log.error({ err }, 'health: database check failed');
    }
    const ok = db === 'ok';
    reply.header('cache-control', 'no-store');
    return reply.status(ok ? 200 : 503).send({
      status: ok ? 'ok' : 'degraded',
      time: new Date().toISOString(),
      db,
      // Timestamps only; `stale` = the daily status job has not succeeded for 26 h (ADR 0021).
      ...(accessJob ? { accessStatusJob: accessJob() } : {}),
      // Status word, freshness flag and age only: no errors, no region, no counts (СА-7). It never
      // changes the HTTP status: an alerts outage must not make a deploy roll back or a probe restart.
      ...(alerts ? { alerts: publicAlerts(alerts()) } : {}),
    });
  });
};
