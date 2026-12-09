// Public routes of the superadmin setup link (ADR 0023). The only platform routes besides sign-in
// that need no session. They work with a valid, unspent link only and answer the same to every bad
// one. The token travels in the body (or a header for the read), never in a URL that gets logged.
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { validate } from '../../http-errors.js';
import type { PlatformModule } from '../modules.js';
import { createTotpVault } from '../vault.js';
import { createSetupService, invalidLink } from './service.js';

export const SETUP_PUBLIC_ROUTES: ReadonlySet<string> = new Set([
  'GET /api/platform/auth/setup',
  'POST /api/platform/auth/setup/start',
  'POST /api/platform/auth/setup/complete',
]);

const BODY_LIMIT = 4 * 1024;
/** A token is 43 characters; anything longer is refused before it reaches the database. */
const token = z.string().min(1).max(128);

const startBody = z.object({ token, password: z.string().min(1).max(256) });
const completeBody = z.object({
  token,
  state: z.string().min(1).max(2048),
  code: z.string().regex(/^\d{6}$/),
});

/** The answers carry secrets or tell about a link: never cached, never leaked through Referer. */
const sensitive = async (_req: unknown, reply: FastifyReply, payload: unknown) => {
  void reply.header('Cache-Control', 'no-store').header('Referrer-Policy', 'no-referrer');
  return payload;
};

export function setupRoutes(limit: { max: number; timeWindowMs: number }): PlatformModule {
  return (scope, { config, clientIp, db, clock }) => {
    if (!config.platformKeySecret) return;
    const service = createSetupService({
      db,
      clock,
      log: scope.log,
      vault: createTotpVault(config.platformKeySecret),
    });
    const options = {
      bodyLimit: BODY_LIMIT,
      onSend: sensitive,
      exposeHeadRoute: false,
      config: { rateLimit: { max: limit.max, timeWindow: limit.timeWindowMs } },
    };

    scope.get('/auth/setup', options, async (req) => {
      const raw = req.headers['x-setup-token'];
      if (typeof raw !== 'string') {
        throw invalidLink();
      }
      return service.inspect(raw);
    });

    scope.post('/auth/setup/start', options, async (req) => {
      const body = validate(req).body(startBody);
      return service.start(body.token, body.password);
    });

    scope.post('/auth/setup/complete', options, async (req, reply) => {
      const body = validate(req).body(completeBody);
      await service.complete(body.token, body.state, body.code, clientIp(req));
      return reply.status(200).send({ ok: true });
    });
  };
}
