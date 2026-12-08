import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Config } from '../config.js';
import { ipBucketKey, type ClientIpResolver } from '../client-ip.js';
import type { PrismaClient } from '../db.js';
import { AppError } from '../http-errors.js';
import { forOrganization } from '../tenant.js';
import { SESSION_COOKIE } from './cookies.js';
import { csrfOriginGuard } from './csrf.js';
import { authRoutes } from './routes.js';
import {
  createAuthService,
  type AuthOptions,
  type AuthService,
  type AuthUser,
  type SupportInfo,
} from './service.js';

export interface RequestAuth {
  user: AuthUser;
  sessionId: string;
  /** Set when the session is a support session ("sign in as the client", ADR 0019). */
  support: SupportInfo | null;
}

declare module 'fastify' {
  interface FastifyInstance {
    authService: AuthService;
    authConfig: Config;
  }
  interface FastifyRequest {
    /** Set by guard(). */
    auth: RequestAuth | null;
  }
}

/** Tenant-scoped client for the signed-in user: the only way handlers should reach org data. */
export function tenantDb(req: FastifyRequest, db: PrismaClient) {
  if (!req.auth) throw new Error('tenantDb() requires guard()');
  return forOrganization(db, req.auth.user.organizationId, req.server.changes.hooksFor(req));
}

const MINUTE = 60_000;

export async function registerAuth(
  app: FastifyInstance,
  deps: { config: Config; db: PrismaClient; options?: AuthOptions; clientIp: ClientIpResolver },
): Promise<void> {
  const { config, db, options = {}, clientIp } = deps;
  const service = createAuthService(db, options);
  app.decorate('authService', service);
  app.decorate('authConfig', config);
  app.decorateRequest('auth', null);

  await app.register(cookie); // unsigned cookie: the value is a random token checked against the DB

  // CSRF: every unsafe request must come from an allowed Origin (see csrf.ts).
  const allowed = new Set([...config.corsOrigins, ...(config.publicUrl ? [config.publicUrl] : [])]);
  app.addHook('onRequest', csrfOriginGuard(allowed, SESSION_COOKIE));

  // Expired sessions are also removed lazily on use; this sweeps abandoned ones.
  const sweep = () =>
    void service.purgeExpired().catch((err) => app.log.error({ err }, 'session purge failed'));
  if (options.purgeOnStart !== false) sweep();
  const timer = setInterval(sweep, 60 * MINUTE);
  timer.unref();
  app.addHook('onClose', async () => clearInterval(timer));

  await app.register(
    async (scope) => {
      const login = options.loginRateLimit ?? { max: 10, timeWindowMs: MINUTE };
      const all = options.authRateLimit ?? { max: 60, timeWindowMs: MINUTE };
      await scope.register(rateLimit, {
        // Not global: the plugin would append its hook AFTER a route's own `guard()` hook, so 401s
        // would escape the limit. The scope-level hook below runs before every route-level hook.
        global: false,
        max: all.max,
        timeWindow: all.timeWindowMs,
        // Attributed client IP: the real client behind Cloudflare, the trusted hop otherwise.
        keyGenerator: (req) => ipBucketKey(clientIp(req)),
        errorResponseBuilder: () =>
          new AppError(429, 'too_many_requests', 'Забагато запитів, спробуйте пізніше'),
      });
      const limitAll = scope.rateLimit();
      scope.addHook('onRequest', async (req, reply) => {
        // Login has its own (stricter) limit set in its route config.
        if (req.routeOptions.config.rateLimit == null) await limitAll.call(scope, req, reply);
      });
      await scope.register(authRoutes, {
        config,
        loginLimit: login,
        clientIp,
        clinicMinFailureMs: options.clinicMinFailureMs ?? 500,
        db,
      });
    },
    { prefix: '/api/auth' },
  );
}

export { guard, isGuard } from './guards.js';
export type { AuthEvent, AuthOptions, AuthUser, Role } from './service.js';
