import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Config } from '../config.js';
import { ipBucketKey, type ClientIpResolver } from '../client-ip.js';
import type { PrismaClient } from '../db.js';
import { AppError } from '../http-errors.js';
import { forOrganization } from '../tenant.js';
import { sessionCookieName } from './cookies.js';
import { csrfOriginGuard } from './csrf.js';
import type { AuditWriter } from '../audit/index.js';
import type { MailTransport } from '../mail/index.js';
import { settleWithin } from '../settle.js';
import type { RecipientLimiter } from '../users/invitation-limits.js';
import { createEntitlements } from '../platform/entitlements/index.js';
import {
  createEmailVerificationService,
  type EmailVerificationService,
} from './email-verification.js';
import { emailResendRoute, emailVerificationRoutes } from './email-verification-routes.js';
import { createRecoveryService, type RecoveryService } from './recovery.js';
import { recoveryRoutes } from './recovery-routes.js';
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
    /** Public invitation accept and password reset (ADR 0022). */
    recovery: RecoveryService;
    /** Confirmation of the e-mail of a user (ADR 0028). */
    emailVerification: EmailVerificationService;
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

const RECOVERY_STOP_WAIT_MS = 4_000;
const MINUTE = 60_000;

export async function registerAuth(
  app: FastifyInstance,
  deps: {
    config: Config;
    db: PrismaClient;
    options?: AuthOptions;
    clientIp: ClientIpResolver;
    audit: AuditWriter;
    transport: MailTransport;
    /** Ceilings of the mails per recipient and clinic, shared with invitations. */
    mailLimiter?: RecipientLimiter;
    clock: () => number;
    /** Floor of the answer time of a password reset request (tests lower it). */
    resetMinMs?: number;
  },
): Promise<void> {
  const { config, db, options = {}, clientIp } = deps;
  const service = createAuthService(db, options);
  app.decorate('authService', service);
  app.decorate('authConfig', config);
  const recovery = createRecoveryService({
    db,
    config,
    transport: deps.transport,
    audit: deps.audit,
    entitlements: createEntitlements({ db }),
    log: app.log,
    clock: deps.clock,
    resetMinMs: deps.resetMinMs ?? 400,
  });
  app.decorate('recovery', recovery);
  app.decorate(
    'emailVerification',
    createEmailVerificationService({
      db,
      config,
      transport: deps.transport,
      mailLimiter: deps.mailLimiter,
      audit: deps.audit,
      log: app.log,
      clock: deps.clock,
    }),
  );
  app.decorateRequest('auth', null);

  await app.register(cookie); // unsigned cookie: the value is a random token checked against the DB

  // CSRF: every unsafe request must come from an allowed Origin (see csrf.ts).
  const allowed = new Set([
    ...config.corsOrigins,
    ...(config.publicUrl ? [config.publicUrl] : []),
    ...(config.cabinetOrigin ? [config.cabinetOrigin] : []),
  ]);
  app.addHook('onRequest', csrfOriginGuard(allowed, sessionCookieName(config)));

  // Expired sessions are also removed lazily on use; this sweeps abandoned ones.
  const sweep = () =>
    void service.purgeExpired().catch((err) => app.log.error({ err }, 'session purge failed'));
  if (options.purgeOnStart !== false) sweep();
  const timer = setInterval(sweep, 60 * MINUTE);
  timer.unref();
  app.addHook('onClose', async () => {
    clearInterval(timer);
    // Background reset mails and journal rows finish before the database closes; a hung mail server
    // must not hold the shutdown.
    if (!(await settleWithin(recovery.idle(), RECOVERY_STOP_WAIT_MS))) {
      app.log.warn('shutdown: password reset mails still in flight');
    }
  });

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
      await scope.register(recoveryRoutes, {
        recovery,
        clientIp,
        accept: login,
        resetRequest: options.resetRateLimit ?? { max: 5, timeWindowMs: MINUTE },
        resetConfirm: login,
      });
      await scope.register(emailVerificationRoutes, {
        verification: app.emailVerification,
        clientIp,
        confirm: login,
      });
    },
    { prefix: '/api/auth' },
  );
  await app.register(emailResendRoute, { verification: app.emailVerification, clientIp });
}

export { guard, isGuard } from './guards.js';
export type { AuthEvent, AuthOptions, AuthUser, Role } from './service.js';
