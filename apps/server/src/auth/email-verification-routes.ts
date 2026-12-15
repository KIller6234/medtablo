// Public confirm and signed-in resend of the e-mail confirmation (ADR 0028), under /api/auth.
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import type { ClientIpResolver } from '../client-ip.js';
import { validate } from '../http-errors.js';
import type { EmailVerificationService } from './email-verification.js';
import { guard } from './guards.js';
import { AUTH_BODY_LIMIT } from './routes.js';

export interface EmailVerificationRoutesOptions {
  verification: EmailVerificationService;
  clientIp: ClientIpResolver;
  /** Per IP and minute. */
  confirm: { max: number; timeWindowMs: number };
}

const confirmBody = z.object({ token: z.string().min(1).max(200) }).strict();
const noBody = z.object({}).strict().optional();

export const emailVerificationRoutes: FastifyPluginAsync<EmailVerificationRoutesOptions> = async (
  app,
  { verification, clientIp, confirm },
) => {
  // A page with a token in its address must not leak it through Referer or be cached.
  app.addHook('onSend', async (_req, reply) => {
    reply.header('referrer-policy', 'no-referrer');
    reply.header('cache-control', 'no-store');
  });
  const limit = (l: { max: number; timeWindowMs: number }) => ({
    bodyLimit: AUTH_BODY_LIMIT,
    config: { rateLimit: { max: l.max, timeWindow: l.timeWindowMs } },
  });

  app.post('/email-verification/confirm', limit(confirm), async (req, reply) => {
    await verification.confirm(validate(req).body(confirmBody).token, clientIp(req));
    return reply.status(204).send();
  });
};

/**
 * The signed-in user asks for the mail of their own address again. Under `/api/account` (not
 * `/api/auth`): a read-only cabinet (suspended or closed access) refuses it like every other unsafe
 * route, and the global limit of the cabinet applies besides the per-user cooldown of the service.
 */
export const EMAIL_RESEND_ROUTE = '/api/account/email-verification/resend';
export const emailResendRoute: FastifyPluginAsync<{
  verification: EmailVerificationService;
  clientIp: ClientIpResolver;
}> = async (app, { verification, clientIp }) => {
  app.post(
    EMAIL_RESEND_ROUTE,
    { bodyLimit: AUTH_BODY_LIMIT, onRequest: guard() },
    async (req, reply) => {
      validate(req).body(noBody);
      await verification.resend(req.auth!.user, clientIp(req));
      reply.header('cache-control', 'no-store');
      return reply.status(204).send();
    },
  );
};
