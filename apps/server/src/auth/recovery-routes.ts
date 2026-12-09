// Public routes of the cabinet that need no session (ADR 0022): accept an invitation, ask for a
// password reset, set the new password. They live under /api/auth, so the Origin check and the
// per-IP limit of that scope apply; each also has a stricter limit of its own.
import {
  invitationAcceptSchema,
  passwordResetConfirmSchema,
  passwordResetRequestSchema,
} from '@medtablo/shared';
import type { FastifyPluginAsync } from 'fastify';
import type { ClientIpResolver } from '../client-ip.js';
import { validate } from '../http-errors.js';
import { AUTH_BODY_LIMIT } from './routes.js';
import type { RecoveryService } from './recovery.js';

export interface RecoveryRoutesOptions {
  recovery: RecoveryService;
  clientIp: ClientIpResolver;
  /** Per IP and minute. */
  accept: { max: number; timeWindowMs: number };
  resetRequest: { max: number; timeWindowMs: number };
  resetConfirm: { max: number; timeWindowMs: number };
}

export const recoveryRoutes: FastifyPluginAsync<RecoveryRoutesOptions> = async (
  app,
  { recovery, clientIp, accept, resetRequest, resetConfirm },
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

  app.post('/invitations/accept', limit(accept), async (req, reply) => {
    await recovery.acceptInvitation(validate(req).body(invitationAcceptSchema), clientIp(req));
    return reply.status(201).send({ ok: true });
  });

  // 202 always: the answer does not say whether the login or the address exists.
  app.post('/password-reset/request', limit(resetRequest), async (req, reply) => {
    const { identifier } = validate(req).body(passwordResetRequestSchema);
    await recovery.requestReset(identifier, clientIp(req));
    return reply.status(202).send({ ok: true });
  });

  app.post('/password-reset/confirm', limit(resetConfirm), async (req, reply) => {
    await recovery.confirmReset(validate(req).body(passwordResetConfirmSchema), clientIp(req));
    return reply.status(204).send();
  });
};
