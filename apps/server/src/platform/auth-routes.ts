import { z } from 'zod';
import { AppError, validate } from '../http-errors.js';
import { clearPlatformCookie, platformCookieName, setPlatformCookie } from './cookies.js';
import { platformGuard } from './guard.js';
import type { PlatformModule } from './modules.js';

/** The only platform routes reachable without a session (exact METHOD + path under the prefix). */
export const PLATFORM_PUBLIC_ROUTES: ReadonlySet<string> = new Set([
  'POST /api/platform/auth/login',
  'POST /api/platform/auth/logout',
]);

const BODY_LIMIT = 4 * 1024;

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
        return { user };
      },
    );

    scope.post('/auth/logout', { bodyLimit: BODY_LIMIT }, async (req, reply) => {
      const token = req.cookies[platformCookieName(config)];
      if (token) await scope.platformAuth.logout(token, clientIp(req));
      clearPlatformCookie(reply, config);
      return reply.status(204).send();
    });

    scope.get('/auth/me', { onRequest: platformGuard() }, async (req) => {
      if (!req.platform) throw new AppError(401, 'unauthorized', 'Потрібна авторизація');
      const row = await db.platformUser.findUnique({
        where: { id: req.platform.user.id },
        select: { canImpersonate: true },
      });
      return { user: { ...req.platform.user, canImpersonate: row?.canImpersonate ?? false } };
    });
  };
}
