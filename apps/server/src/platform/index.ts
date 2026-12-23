// The superadmin API (ADR 0017): everything under /api/platform, with its own cookie, sessions,
// Origin list and rate limits. Not registered at all in production without its two variables.
import rateLimit from '@fastify/rate-limit';
import type { FastifyInstance } from 'fastify';
import { ipBucketKey } from '../client-ip.js';
import { AppError } from '../http-errors.js';
import { broadEntries, createPlatformIpGuard } from './allowlist.js';
import { authRoutes, PLATFORM_PUBLIC_ROUTES } from './auth-routes.js';
import { PLATFORM_PREFIX, platformOriginGuard } from './csrf.js';
import { isStepUpHook, platformGuardRoles } from './guard.js';
import { SETUP_PUBLIC_ROUTES, setupRoutes } from './setup/routes.js';
import type { PartnerLimits } from './partners/access.js';
import { PLATFORM_MODULES, type PlatformDeps, type PlatformModule } from './modules.js';
import { createPlatformAuth } from './service.js';
import { createSecretBoxFor } from './settings/factory.js';
import { createPlatformSettings } from './settings/store.js';
import { createTotpVault } from './vault.js';

declare module 'fastify' {
  interface FastifyInstance {
    /** Every platform route with whether it needs a step-up (the route-table test of ADR 0038). */
    platformRouteSteps: { method: string; url: string; stepUp: boolean }[];
  }
}

export interface PlatformOptions {
  /** Sign-in attempts per IP (default 10 per minute). */
  loginRateLimit?: { max: number; timeWindowMs: number };
  /** Every other platform request per IP (default 300 per minute). */
  rateLimit?: { max: number; timeWindowMs: number };
  /** Bulk changes (ДП-8) per IP (default 10 per minute). */
  bulkRateLimit?: { max: number; timeWindowMs: number };
  /** Dashboard reads per IP and per user (default 30 per minute). */
  dashboardRateLimit?: { max: number; timeWindowMs: number };
  /** Partner routes per partner login (default 120 reads and 20 changes per minute). */
  partnerRateLimit?: PartnerLimits;
  /** Minimum duration of a refused sign-in (tests); default PLATFORM_MIN_FAILURE_MS. */
  minFailureMs?: number;
  /** Additional route modules (tests). */
  modules?: readonly PlatformModule[];
}

const MINUTE = 60_000;

/** Register after the cookie parser (registerAuth) and before the global API rate limit. */
export async function registerPlatform(
  app: FastifyInstance,
  deps: Omit<PlatformDeps, 'settings'> & {
    settings?: PlatformDeps['settings'];
    options?: PlatformOptions;
    purgeOnStart: boolean;
  },
): Promise<void> {
  const { config, db, clock, options = {} } = deps;
  if (!config.platformEnabled || !config.platformKeySecret) {
    app.log.warn('platform routes are off: set PLATFORM_KEY_SECRET and PLATFORM_ORIGINS');
    return;
  }
  const auth = createPlatformAuth({
    db,
    clock,
    log: app.log,
    vault: createTotpVault(config.platformKeySecret),
    idleMs: config.platformSessionIdleMs,
    ...(options.minFailureMs === undefined ? {} : { minFailureMs: options.minFailureMs }),
  });
  app.decorate('platformAuth', auth);
  app.decorateRequest('platform', null);
  const routeSteps: { method: string; url: string; stepUp: boolean }[] = [];
  app.decorate('platformRouteSteps', routeSteps);
  // First: a refused address must not reach the Origin check, the limits or any route.
  if (config.platformIpAllowlist.length > 0) {
    if (config.isProduction && !config.cloudflareMode) {
      app.log.warn(
        'PLATFORM_IP_ALLOWLIST is set but CLOUDFLARE_MODE is off in production: behind Cloudflare the allowlist sees the Cloudflare address, not the client',
      );
    }
    for (const entry of broadEntries(config.platformIpAllowlist)) {
      app.log.warn({ entry }, 'PLATFORM_IP_ALLOWLIST entry is very wide (IPv4 < /16, IPv6 < /32)');
    }
    app.addHook(
      'onRequest',
      createPlatformIpGuard({
        cidrs: config.platformIpAllowlist,
        clientIp: deps.clientIp,
        db,
        log: app.log,
        clock,
      }),
    );
  }
  app.addHook('onRequest', platformOriginGuard(new Set(config.platformOrigins)));

  const sweep = () =>
    void auth
      .purgeExpired()
      .catch((err) => app.log.error({ err }, 'platform session purge failed'));
  if (deps.purgeOnStart) sweep();
  const timer = setInterval(sweep, 60 * MINUTE);
  timer.unref();
  app.addHook('onClose', async () => clearInterval(timer));

  const login = options.loginRateLimit ?? { max: 10, timeWindowMs: MINUTE };
  const all = options.rateLimit ?? { max: 300, timeWindowMs: MINUTE };
  await app.register(
    async (scope) => {
      // Deny by default: a route without platformGuard() does not get registered at all.
      scope.addHook('onRoute', (route) => {
        const guarded = ([] as unknown[])
          .concat(route.onRequest ?? [])
          .some((hook) => platformGuardRoles(hook) !== undefined);
        const stepUp = ([] as unknown[]).concat(route.onRequest ?? []).some(isStepUpHook);
        for (const method of ([] as string[]).concat(route.method)) {
          routeSteps.push({ method, url: route.url, stepUp });
          if (
            !guarded &&
            !PLATFORM_PUBLIC_ROUTES.has(`${method} ${route.url}`) &&
            !SETUP_PUBLIC_ROUTES.has(`${method} ${route.url}`)
          ) {
            throw new Error(`Platform route without platformGuard(): ${method} ${route.url}`);
          }
        }
      });
      // An own plugin instance, like /api/auth: scope hook so that 401s are counted too.
      await scope.register(rateLimit, {
        global: false,
        max: all.max,
        timeWindow: all.timeWindowMs,
        keyGenerator: (req) => ipBucketKey(deps.clientIp(req)),
        errorResponseBuilder: () =>
          new AppError(429, 'too_many_requests', 'Забагато запитів, спробуйте пізніше'),
      });
      const limitAll = scope.rateLimit();
      scope.addHook('onRequest', async (req, reply) => {
        if (req.routeOptions.config.rateLimit == null) await limitAll.call(scope, req, reply);
      });
      const modules = [
        authRoutes(login),
        setupRoutes(login),
        ...PLATFORM_MODULES,
        ...(options.modules ?? []),
      ];
      const settings =
        deps.settings ??
        createPlatformSettings({ db, box: createSecretBoxFor(config), log: app.log });
      const moduleDeps: PlatformDeps = { config, db, clock, clientIp: deps.clientIp, settings };
      if (options.bulkRateLimit) moduleDeps.bulkRateLimit = options.bulkRateLimit;
      if (options.dashboardRateLimit) moduleDeps.dashboardRateLimit = options.dashboardRateLimit;
      if (options.partnerRateLimit) moduleDeps.partnerRateLimit = options.partnerRateLimit;
      for (const register of modules) await register(scope, moduleDeps);
    },
    { prefix: PLATFORM_PREFIX },
  );
}
