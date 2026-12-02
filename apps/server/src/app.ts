import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { createAuditWriter, registerAudit } from './audit/index.js';
import { registerAppearanceRoutes } from './appearance/routes.js';
import { registerAuditRoutes } from './audit/routes.js';
import { registerAuth, type AuthOptions } from './auth/index.js';
import { registerDoctorImportRoutes, type ImportRateLimit } from './doctors/import-routes.js';
import { registerDoctorRoutes } from './doctors/routes.js';
import { registerFloorRoutes } from './floors/routes.js';
import { registerScreens, type ScreensOptions } from './screens/index.js';
import type { Config } from './config.js';
import type { PrismaClient } from './db.js';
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
  /** Database client for auth; defaults to the shared lazily-created one. */
  db?: PrismaClient;
  /** Auth tuning and the audit hook (task 1.5). */
  auth?: AuthOptions;
  /** Per-user limit of the Excel import routes (tests); default 10 per minute. */
  importRateLimit?: ImportRateLimit;
  /** Clock of the screens module (pairing TTL, throttles, online status); default `Date.now`. */
  clock?: () => number;
  /** Throttle overrides of the screens module (tests). */
  screens?: ScreensOptions;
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

  // Imported lazily so that tests which inject their own client (or mock the DB check) never
  // load the generated Prisma client or open a connection pool.
  const db = opts.db ?? (await import('./db.js')).prisma();
  const audit = createAuditWriter(db, app.log, opts.auth?.lockMs);
  registerAudit(app, { writer: audit });

  await registerAuth(app, {
    config,
    db,
    // With a mocked DB check and no injected client there is no database to purge.
    options: {
      purgeOnStart: !(opts.checkDb && !opts.db),
      ...opts.auth,
      onEvent: async (e) => {
        await audit.onAuthEvent(e);
        await opts.auth?.onEvent?.(e);
      },
    },
  });

  await registerAuditRoutes(app, db);
  await registerFloorRoutes(app, db);
  await registerAppearanceRoutes(app, db);
  await registerDoctorImportRoutes(app, db, opts.importRateLimit);
  await registerDoctorRoutes(app, db);
  await registerScreens(app, {
    db,
    clock: opts.clock ?? Date.now,
    log: app.log,
    ...(opts.screens ? { options: opts.screens } : {}),
  });

  // Realtime: `await app.register(websocket)` from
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
