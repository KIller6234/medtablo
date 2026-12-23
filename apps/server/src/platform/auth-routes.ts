import { z } from 'zod';
import { AppError, validate } from '../http-errors.js';
import { clearPlatformCookie, platformCookieName, setPlatformCookie } from './cookies.js';
import { platformGuard } from './guard.js';
import type { PlatformUserView } from './roles.js';
import { PLATFORM_STEP_UP_TTL_MS } from './service.js';
import type { PlatformModule } from './modules.js';

/** The only platform routes reachable without a session (exact METHOD + path under the prefix). */
export const PLATFORM_PUBLIC_ROUTES: ReadonlySet<string> = new Set([
  'POST /api/platform/auth/login',
  'POST /api/platform/auth/logout',
]);

const BODY_LIMIT = 4 * 1024;
/** What every session needs, a partner's too (ADR 0050): who am I, sign out everywhere, step-up. */
const SESSION_ROLES = ['owner', 'manager', 'partner'] as const;

/** The partner id stays on the server: the screens need the role only (ADR 0050). */
const publicUser = ({ partnerId: _partnerId, ...user }: PlatformUserView) => {
  void _partnerId;
  return user;
};

const loginBody = z.object({
  email: z
    .string()
    .trim()
    .min(1)
    .max(254)
    .transform((v) => v.toLowerCase()),
  password: z.string().min(1).max(256),
  code: z.string().regex(/^\d{6}$/),
});

const stepUpBody = z.object({ code: z.string().regex(/^\d{6}$/) }).strict();

export function authRoutes(loginLimit: { max: number; timeWindowMs: number }): PlatformModule {
  return (scope, { config, clientIp, db }) => {
    scope.post(
      '/auth/login',
      {
        bodyLimit: BODY_LIMIT,
        config: { rateLimit: { max: loginLimit.max, timeWindow: loginLimit.timeWindowMs } },
      },
      async (req, reply) => {
        const body = validate(req).body(loginBody);
        const { token, user } = await scope.platformAuth.login(
          body,
          clientIp(req),
          req.cookies[platformCookieName(config)],
        );
        setPlatformCookie(reply, config, token);
        return { user: publicUser(user) };
      },
    );

    scope.post('/auth/logout', { bodyLimit: BODY_LIMIT }, async (req, reply) => {
      const token = req.cookies[platformCookieName(config)];
      if (token) await scope.platformAuth.logout(token, clientIp(req));
      clearPlatformCookie(reply, config);
      return reply.status(204).send();
    });

    // "Sign out everywhere": every session of this user, the current one included.
    scope.post(
      '/auth/logout-all',
      { onRequest: platformGuard(...SESSION_ROLES), bodyLimit: BODY_LIMIT },
      async (req, reply) => {
        await scope.platformAuth.logoutAll(req.platform!.user, clientIp(req));
        clearPlatformCookie(reply, config);
        return reply.status(204).send();
      },
    );

    // Step-up (ADR 0038): a fresh code opens the sensitive actions of this session for 5 minutes.
    scope.post(
      '/auth/step-up',
      {
        onRequest: platformGuard(...SESSION_ROLES),
        bodyLimit: BODY_LIMIT,
        config: { rateLimit: { max: loginLimit.max, timeWindow: loginLimit.timeWindowMs } },
      },
      async (req) => {
        const { code } = validate(req).body(stepUpBody);
        const { until } = await scope.platformAuth.stepUp(
          req.platform!.user,
          req.platform!.sessionId,
          code,
          clientIp(req),
        );
        return { until: new Date(until).toISOString(), ttlSeconds: PLATFORM_STEP_UP_TTL_MS / 1000 };
      },
    );

    scope.get('/auth/me', { onRequest: platformGuard(...SESSION_ROLES) }, async (req) => {
      if (!req.platform) throw new AppError(401, 'unauthorized', 'Потрібна авторизація');
      const row = await db.platformUser.findUnique({
        where: { id: req.platform.user.id },
        select: { canImpersonate: true },
      });
      const until = scope.platformAuth.stepUpUntil(req.platform.sessionId);
      return {
        user: { ...publicUser(req.platform.user), canImpersonate: row?.canImpersonate ?? false },
        stepUpUntil: until === null ? null : new Date(until).toISOString(),
      };
    });
  };
}
