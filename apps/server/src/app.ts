import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import type { Config } from './config.js';
import { registerErrorHandling } from './http-errors.js';
import { healthRoutes, type DbCheck } from './routes/health.js';

const SENSITIVE_KEYS = [
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'password',
  'passwordHash',
  'token',
  'tokenHash',
  'apiKey',
  'key',
  'secret',
];

/** Fields that must never reach the logs: at the top level, up to 3 levels deep, and in req/res headers. */
export const LOG_REDACT_PATHS = SENSITIVE_KEYS.flatMap((k) =>
  ['', '*', '*.*', '*.*.*', 'req.headers', 'res.headers'].map((prefix) =>
    prefix === '' ? `["${k}"]` : `${prefix}["${k}"]`,
  ),
);

/** Request serializer without the query string (it may carry a screen token). */
function serializeReq(req: FastifyRequest): Record<string, unknown> {
  // Plain objects logged under a `req` key are passed through unchanged (redaction still applies).
  if (typeof req?.url !== 'string') return req as unknown as Record<string, unknown>;
  return {
    method: req.method,
    url: req.url.split('?')[0],
    host: req.host,
    remoteAddress: req.ip,
    remotePort: req.socket?.remotePort,
  };
}

export interface BuildAppOptions {
  config: Config;
  /** Liveness probe for the database; defaults to Prisma `select 1`. Injected in tests. */
  checkDb?: DbCheck;
  /** Max time for the health DB probe, ms (default 2500). */
  dbCheckTimeoutMs?: number;
  /** Custom log destination (tests). */
  logStream?: { write(msg: string): void };
}

export async function buildApp(opts: BuildAppOptions): Promise<FastifyInstance> {
  const { config } = opts;
  const app = Fastify({
    logger: {
      level: config.logLevel,
      serializers: { req: serializeReq },
      redact: { paths: LOG_REDACT_PATHS, censor: '[Redacted]' },
      ...(opts.logStream ? { stream: opts.logStream } : {}),
    },
    bodyLimit: 1024 * 1024,
    trustProxy: config.isProduction ? 'loopback' : false, // Nginx on the same host only
  });

  registerErrorHandling(app);

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: { defaultSrc: ["'self'"], frameAncestors: ["'none'"], objectSrc: ["'none'"] },
    },
    hsts: config.isProduction ? { maxAge: 15552000, includeSubDomains: true } : false,
  });

  await app.register(cors, {
    // Exact allow-list only; an empty list means no cross-origin access at all. Never a wildcard.
    origin: (origin, cb) => cb(null, origin !== undefined && config.corsOrigins.includes(origin)),
    credentials: true, // sent only together with an allowed Origin
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
  });

  // @fastify/cors adds Allow-Credentials unconditionally; keep it only for allowed origins.
  app.addHook('onSend', async (_req, reply) => {
    if (!reply.hasHeader('access-control-allow-origin')) {
      reply.removeHeader('access-control-allow-credentials');
    }
  });

  // Task 1.4+: cookie sessions, rate limit. Realtime: `await app.register(websocket)` from
  // @fastify/websocket goes here, before routes (added with the first WS route).

  const checkDb = opts.checkDb ?? (await defaultDbCheck());
  await app.register(healthRoutes, { checkDb, timeoutMs: opts.dbCheckTimeoutMs ?? 2500 });

  return app;
}

async function defaultDbCheck(): Promise<DbCheck> {
  const { prisma } = await import('./db.js');
  return async () => {
    await prisma().$queryRaw`select 1`;
  };
}
