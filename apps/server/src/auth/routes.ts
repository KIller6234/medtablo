import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import type { ClientIpResolver } from '../client-ip.js';
import type { Config } from '../config.js';
import { AppError, validate } from '../http-errors.js';
import { guard } from './guards.js';
import { clearSessionCookie, SESSION_COOKIE, setSessionCookie } from './cookies.js';

/** Pre-auth by design: login and logout take a tiny body (login + password need well under 1 KiB). */
export const AUTH_BODY_LIMIT = 4 * 1024;

const loginBody = z.object({
  login: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .transform((v) => v.toLowerCase()),
  password: z.string().min(1).max(256),
});

const publicUser = (u: { id: string; login: string; name: string; role: string }) => ({
  id: u.id,
  login: u.login,
  name: u.name,
  role: u.role,
});

export const authRoutes: FastifyPluginAsync<{
  config: Config;
  loginLimit: { max: number; timeWindowMs: number };
  clientIp: ClientIpResolver;
}> = async (app, { config, loginLimit, clientIp }) => {
  const service = app.authService;

  app.post(
    '/login',
    {
      bodyLimit: AUTH_BODY_LIMIT,
      config: { rateLimit: { max: loginLimit.max, timeWindow: loginLimit.timeWindowMs } },
    },
    async (req, reply) => {
      const { login, password } = validate(req).body(loginBody);
      // The attributed IP goes into the audit journal of the auth events.
      const { token, user } = await service.login(login, password, clientIp(req));
      setSessionCookie(reply, config, token, service.maxAgeSec);
      reply.header('cache-control', 'no-store');
      return { user: publicUser(user) };
    },
  );

  app.post('/logout', { bodyLimit: AUTH_BODY_LIMIT }, async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    if (token) await service.logout(token, clientIp(req));
    clearSessionCookie(reply, config);
    return reply.status(204).send();
  });

  app.get('/me', { onRequest: guard() }, async (req, reply) => {
    if (!req.auth) throw new AppError(401, 'unauthorized', 'Потрібна авторизація');
    reply.header('cache-control', 'no-store');
    return { user: publicUser(req.auth.user) };
  });
};
