// Screens: pairing by code, device token, heartbeat (task 2.5, ADR 0005).
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { SCREEN_LIMITS } from '@medtablo/shared';
import type { ClientIpResolver } from '../client-ip.js';
import type { PrismaClient } from '../db.js';
import { forOrganization, NOOP_HOOKS } from '../tenant.js';
import { createAttempts } from './attempts.js';
import { createStateCache, STATE_GZIP_WARN_BYTES, type StateCache } from './state-cache.js';
import { createRequireScreen } from './guards.js';
import { DEFAULT_LIMITS, type ScreensOptions } from './limits.js';
import { createKnownTokens } from './known-tokens.js';
import { createLiveness } from './liveness.js';
import { createPairService } from './pair-service.js';
import { createMemoryPairingStore } from './pairing-store.js';
import { registerPlayerRoutes } from './player-routes.js';
import { registerScreenAdminRoutes } from './routes.js';

export type { ScreensOptions } from './limits.js';

declare module 'fastify' {
  interface FastifyInstance {
    /** The player state cache (tests read its counters). */
    stateCache: StateCache;
  }
}

export async function registerScreens(
  app: FastifyInstance,
  deps: {
    db: PrismaClient;
    clock: () => number;
    log: FastifyBaseLogger;
    clientIp: ClientIpResolver;
    options?: ScreensOptions;
    stateCache?: { max?: number; ttlMs?: number; gzipWarnBytes?: number };
  },
): Promise<void> {
  const { db, clock, log, clientIp } = deps;
  const limits = { ...DEFAULT_LIMITS, ...deps.options?.limits };
  app.decorateRequest('screen', null);

  const store = createMemoryPairingStore(
    { ttlMs: SCREEN_LIMITS.pairTtlMs, globalLive: limits.globalLive, ipLive: limits.ipLive },
    clock,
  );
  const liveness = createLiveness({
    clock,
    write: async (screenId, organizationId, at) => {
      const { count } = await forOrganization(db, organizationId, NOOP_HOOKS).screen.updateMany({
        where: { id: screenId },
        data: { lastSeenAt: at },
      });
      return count > 0;
    },
    onError: (err) => log.error({ err }, 'screen lastSeenAt write failed'),
  });
  const stateCache = createStateCache({
    versions: app.changes.versions,
    settledAt: app.changes.settledAt,
    ...deps.stateCache,
    onLarge: (gzipBytes, organizationId) =>
      log.warn(
        {
          gzipBytes,
          organizationId,
          limit: deps.stateCache?.gzipWarnBytes ?? STATE_GZIP_WARN_BYTES,
        },
        'player state is large (gzip): consider fewer languages or shorter texts',
      ),
  });
  app.decorate('stateCache', stateCache);
  const known = createKnownTokens();
  const service = createPairService({
    db,
    store,
    attempts: createAttempts(limits, clock),
    known,
    clock,
  });

  await app.register(async (scope) => {
    // Device and pairing answers must never be cached by a browser, proxy or the Service Worker.
    scope.addHook('onSend', async (_req, reply) => {
      reply.header('cache-control', 'no-store');
    });
    registerScreenAdminRoutes(scope, { db, service, liveness, clock, clientIp });
    registerPlayerRoutes(scope, {
      db,
      service,
      liveness,
      known,
      requireScreen: createRequireScreen(db, known),
      limits,
      clock,
      clientIp,
      stateCache,
    });
  });

  // Newest heartbeats still held in memory are written once on shutdown.
  app.addHook('onClose', async () => liveness.flushAll());
}
