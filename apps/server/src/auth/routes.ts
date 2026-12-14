import { setTimeout as sleep } from 'node:timers/promises';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import type { ClientIpResolver } from '../client-ip.js';
import type { Config } from '../config.js';
import type { PrismaClient } from '../db.js';
import { AppError, validate } from '../http-errors.js';
import { forOrganization, NOOP_HOOKS } from '../tenant.js';
import { guard } from './guards.js';
import { SUPPORT_SESSION_TTL_MS } from './impersonation-policy.js';
import {
  clearLegacySessionCookie,
  clearSessionCookie,
  sessionCookieName,
  setSessionCookie,
} from './cookies.js';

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
  /** The uuid or slug of the branded page the sign-in came from. */
  clinic: z.string().min(1).max(100).optional(),
});

const exchangeBody = z.object({ ticket: z.string().min(1).max(256) });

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
  clinicMinFailureMs: number;
  db: PrismaClient;
}> = async (app, { config, loginLimit, clientIp, clinicMinFailureMs, db }) => {
  const service = app.authService;

  app.post(
    '/login',
    {
      bodyLimit: AUTH_BODY_LIMIT,
      config: { rateLimit: { max: loginLimit.max, timeWindow: loginLimit.timeWindowMs } },
    },
    async (req, reply) => {
      const { login, password, clinic } = validate(req).body(loginBody);
      const started = performance.now();
      // The attributed IP goes into the audit journal of the auth events.
      const { token, user } = await service
        .login(login, password, clientIp(req), clinic)
        .catch(async (err: unknown) => {
          // On a clinic page every refusal takes the same time, whoever the login belongs to.
          if (clinic !== undefined) {
            await sleep(Math.max(0, clinicMinFailureMs - (performance.now() - started)));
          }
          throw err;
        });
      setSessionCookie(reply, config, token, service.maxAgeSec);
      clearLegacySessionCookie(reply, config);
      reply.header('cache-control', 'no-store');
      return { user: publicUser(user) };
    },
  );

  app.post('/logout', { bodyLimit: AUTH_BODY_LIMIT }, async (req, reply) => {
    const token = req.cookies[sessionCookieName(config)];
    if (token) await service.logout(token, clientIp(req));
    clearSessionCookie(reply, config);
    clearLegacySessionCookie(reply, config);
    return reply.status(204).send();
  });

  app.get('/me', { onRequest: guard() }, async (req, reply) => {
    if (!req.auth) throw new AppError(401, 'unauthorized', 'Потрібна авторизація');
    const { user, support } = req.auth;
    let impersonation: { organizationName: string; by: string; expiresAt: string } | null = null;
    if (support) {
      const org = await forOrganization(db, user.organizationId, NOOP_HOOKS).organization.findFirst(
        {
          select: { name: true },
        },
      );
      impersonation = {
        organizationName: org?.name ?? '',
        by: support.by,
        expiresAt: support.expiresAt.toISOString(),
      };
    }
    reply.header('cache-control', 'no-store');
    return { user: publicUser(user), impersonation };
  });

  // The cabinet's side of "sign in as the client" (ADR 0019): the ticket from the superadmin is
  // spent here for a 30-minute session. Public like login, with the same Origin check and limit.
  app.post(
    '/impersonation/exchange',
    {
      bodyLimit: AUTH_BODY_LIMIT,
      config: { rateLimit: { max: loginLimit.max, timeWindow: loginLimit.timeWindowMs } },
    },
    async (req, reply) => {
      const { ticket } = validate(req).body(exchangeBody);
      const { token } = await service.exchangeSupportTicket(ticket, clientIp(req));
      setSessionCookie(reply, config, token, SUPPORT_SESSION_TTL_MS / 1000);
      reply.header('cache-control', 'no-store');
      return { ok: true };
    },
  );

  app.post(
    '/impersonation/end',
    { onRequest: guard(), bodyLimit: AUTH_BODY_LIMIT },
    async (req, reply) => {
      const { auth } = req;
      if (!auth?.support) {
        throw new AppError(400, 'not_impersonation', 'Це не сесія підтримки');
      }
      await service.endSupport(
        {
          id: auth.sessionId,
          organizationId: auth.user.organizationId,
          impersonatedBy: auth.support.byId,
        },
        'staff',
        clientIp(req),
      );
      clearSessionCookie(reply, config);
      return reply.status(204).send();
    },
  );
};
