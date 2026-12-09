import type { FastifyPluginAsync } from 'fastify';

import type { JobHealth } from '../jobs/access-status.js';

export type DbCheck = () => Promise<void>;

function withTimeout(check: DbCheck, ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('database check timed out')), ms);
  });
  return Promise.race([check(), timeout]).finally(() => clearTimeout(timer));
}

/** GET /api/health: liveness + DB check. Exposes no versions, hosts, or error text. */
export const healthRoutes: FastifyPluginAsync<{
  checkDb: DbCheck;
  timeoutMs: number;
  accessJob?: () => JobHealth;
}> = async (app, { checkDb, timeoutMs, accessJob }) => {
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
    });
  });
};
