// Screens: pairing by code, device token, heartbeat (task 2.5, ADR 0005).
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { SCREEN_LIMITS, type ClientKind } from '@medtablo/shared';
import type { ClientIpResolver } from '../client-ip.js';
import type { PrismaClient } from '../db.js';
import { createEntitlements } from '../platform/entitlements/index.js';
import { forOrganization, NOOP_HOOKS } from '../tenant.js';
import { createAttempts } from './attempts.js';
import type { QueueReader } from '../queue/service.js';
import type { AlertReader } from './player-state.js';
import { createStateCache, STATE_GZIP_WARN_BYTES, type StateCache } from './state-cache.js';
import { createRequireScreen, createResolveScreen } from './guards.js';
import { createScreenAuth, type ScreenAuth } from './screen-auth.js';
import { createUnknownThrottle } from './unknown-throttle.js';
import { DEFAULT_LIMITS, type ScreensOptions } from './limits.js';
import { unscopedAuthRepo } from '../auth/unscoped.js';
import { createKnownTokens } from './known-tokens.js';

/** Same size as the `KnownTokens` bound (the newest screens win). */
const KNOWN_WARM_LIMIT = 10_000;
import { registerScreenGroupRoutes } from './group-routes.js';
import { createLiveness } from './liveness.js';
import { createPairService } from './pair-service.js';
import { createMemoryPairingStore } from './pairing-store.js';
import { registerPlayerRoutes } from './player-routes.js';
import { registerScreenAdminRoutes } from './routes.js';

export type { ScreensOptions } from './limits.js';

export interface ScreenControl {
  /**
   * After the token of a screen was cleared in the database: forget its hash, drop the live
   * socket (`revoked` + 4401, the player asks for a new code) and the in-memory liveness.
   */
  revoked(screenId: string, tokenHash: string | null): void;
  /** The device kind of the last heartbeat this process saw (browser or android), else null. */
  deviceOf(screenId: string): ClientKind | null;
}

declare module 'fastify' {
  interface FastifyInstance {
    /** The player state cache (tests read its counters). */
    stateCache: StateCache;
    /** What a token revocation must also do in memory (the platform unpair uses it, СА-5). */
    screenControl: ScreenControl;
  }
}

export async function registerScreens(
  app: FastifyInstance,
  deps: {
    db: PrismaClient;
    /** Source of the `alert` block of the player state (6.1). */
    alerts: AlertReader;
    /** Source of the `queue` block of the player state (7.2). */
    queue: QueueReader;
    /** Hostnames the embed block may never frame (ADR 0029). */
    embedOwn?: readonly string[];
    clock: () => number;
    log: FastifyBaseLogger;
    clientIp: ClientIpResolver;
    options?: ScreensOptions;
    stateCache?: { max?: number; ttlMs?: number; gzipWarnBytes?: number };
    /** Warm `KnownTokens` from the Screen table at start (false when there is no database). */
    warmKnown?: boolean;
    authConcurrency?: number;
  },
): Promise<ScreenAuth> {
  const { db, clock, log, clientIp } = deps;
  const limits = { ...DEFAULT_LIMITS, ...deps.options?.limits };
  app.decorateRequest('screen', null);

  const store = createMemoryPairingStore(
    { ttlMs: SCREEN_LIMITS.pairTtlMs, globalLive: limits.globalLive, ipLive: limits.ipLive },
    clock,
  );
  const liveness = createLiveness({
    clock,
    write: async (screenId, organizationId, at, device) => {
      const { count } = await forOrganization(db, organizationId, NOOP_HOOKS).screen.updateMany({
        where: { id: screenId },
        data: { lastSeenAt: at, ...device },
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
  const unknown = createUnknownThrottle(limits, clock);
  app.decorate('screenControl', {
    revoked(screenId: string, tokenHash: string | null) {
      if (tokenHash) known.delete(tokenHash);
      app.realtime.closeScreen(screenId);
      liveness.drop(screenId);
    },
    deviceOf: (screenId: string) => liveness.get(screenId)?.beat?.client ?? null,
  } satisfies ScreenControl);
  if (deps.warmKnown !== false) {
    // After a restart every returning screen would count as an "unknown token" and an attacker
    // with random tokens could spend the shared budget they need. `known` never authenticates
    // (the row does), so warming it only decides which budget a lookup is charged to.
    try {
      const hashes = await unscopedAuthRepo(db).listScreenTokenHashes(KNOWN_WARM_LIMIT);
      for (const hash of hashes.reverse()) known.add(hash); // newest last = most recent
    } catch (err) {
      log.warn({ err: (err as Error).name }, 'could not warm the known screen tokens');
    }
  }
  const service = createPairService({
    db,
    store,
    attempts: createAttempts(limits, clock),
    known,
    clock,
    entitlements: createEntitlements({ db, clock }),
  });

  await app.register(async (scope) => {
    // Device and pairing answers must never be cached by a browser, proxy or the Service Worker.
    scope.addHook('onSend', async (_req, reply) => {
      reply.header('cache-control', 'no-store');
    });
    const adminDeps = {
      db,
      service,
      liveness,
      clock,
      clientIp,
      known,
      entitlements: createEntitlements({ db, clock }),
    };
    registerScreenAdminRoutes(scope, adminDeps);
    registerScreenGroupRoutes(scope, adminDeps);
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
      unknown,
      alerts: deps.alerts,
      queue: deps.queue,
      ...(deps.embedOwn ? { embedOwn: deps.embedOwn } : {}),
    });
  });

  // Newest heartbeats still held in memory are written once on shutdown.
  app.addHook('onClose', async () => liveness.flushAll());

  // For the WebSocket (realtime/): same token rules and the same unknown-token budget.
  return createScreenAuth({
    resolve: createResolveScreen(db, known),
    known,
    unknown,
    ...(deps.authConcurrency ? { concurrency: deps.authConcurrency } : {}),
  });
}
