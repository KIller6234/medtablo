// GET /api/platform/dashboard (СА-1): the owner and the manager (ADR 0017), read only. The journal
// block is the owner's alone, like the journal itself.
//
// No cache: the figures are a handful of indexed counts, and an operator who just changed an access
// expects the page to show it. The response says `no-store`.
import { kyivDay } from '../clients/dates.js';
import type { FastifyRequest } from 'fastify';
import { ipBucketKey } from '../../client-ip.js';
import { AppError } from '../../http-errors.js';
import { platformGuard } from '../guard.js';
import type { PlatformModule } from '../modules.js';
import { clientsBlock, eventsBlock, expiringBlock, screensBlock } from './service.js';

/** About ten queries per call: 30 a minute is far above a person pressing "refresh". */
const DEFAULT_LIMIT = { max: 30, timeWindowMs: 60_000 };

export const dashboardModule: PlatformModule = (
  scope,
  { db, clock, clientIp, dashboardRateLimit },
) => {
  // Per IP BEFORE the guard (a 401 or 403 is counted too) and per user after it, as bulk-extend.
  const limit = dashboardRateLimit ?? DEFAULT_LIMIT;
  const window = { max: limit.max, timeWindow: limit.timeWindowMs };
  const perIp = scope.createRateLimit({
    ...window,
    keyGenerator: (req) => `dashboard:${ipBucketKey(clientIp(req))}`,
  });
  const perUser = scope.createRateLimit({
    ...window,
    keyGenerator: (req) => `dashboard:${req.platform?.user.id ?? ipBucketKey(clientIp(req))}`,
  });
  const check = (run: typeof perIp) => async (req: FastifyRequest) => {
    const result = await run(req);
    if (!result.isAllowed && result.isExceeded) {
      throw new AppError(429, 'too_many_requests', 'Забагато запитів, спробуйте пізніше');
    }
  };
  const onRequest = [check(perIp), platformGuard('owner', 'manager'), check(perUser)];
  scope.get('/dashboard', { onRequest }, async (req, reply) => {
    const now = clock();
    const owner = req.platform!.user.role === 'owner';
    const failed: string[] = [];
    const block = async <T>(name: string, run: () => Promise<T>): Promise<T | null> => {
      try {
        return await run();
      } catch (err) {
        req.log.error({ err, block: name }, 'dashboard block failed');
        failed.push(name);
        return null;
      }
    };
    const [clients, expiring, screens, services, events] = await Promise.all([
      block('clients', () => clientsBlock(db)),
      block('expiring', () => expiringBlock(db, now)),
      block('screens', () => screensBlock(db, now)),
      block('services', async () => {
        const s = await scope.monitoring.snapshot();
        return {
          db: s.db,
          accessStatusJob: {
            enabled: s.accessStatusJob.enabled,
            stale: s.accessStatusJob.stale,
            lastSuccessAt: s.accessStatusJob.lastSuccessAt,
          },
          alerts: {
            status: s.alerts.status,
            problem: s.alerts.problem,
            lastSuccessAt: s.alerts.lastSuccessAt,
          },
          problems: s.problems,
        };
      }),
      owner ? block('events', () => eventsBlock(db)) : Promise.resolve(undefined),
    ]);
    reply.header('cache-control', 'no-store');
    return {
      generatedAt: new Date(now).toISOString(),
      today: kyivDay(now),
      failed: failed.sort(),
      clients,
      expiring,
      screens,
      services,
      ...(owner ? { events } : {}),
    };
  });
};
