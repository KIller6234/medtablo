import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { createAuditWriter, registerAudit } from './audit/index.js';
import {
  createClientIpResolver,
  createCloudflareMatcher,
  ipBucketKey,
  type ClientIpResolver,
} from './client-ip.js';
import { registerAppearanceRoutes } from './appearance/routes.js';
import { registerAuditRoutes } from './audit/routes.js';
import { isGuard, registerAuth, type AuthOptions } from './auth/index.js';
import { registerDoctorImportRoutes } from './doctors/import-routes.js';
import type { ImportRateLimit } from './user-limiter.js';
import { registerDoctorRoutes } from './doctors/routes.js';
import { registerFloorRoutes } from './floors/routes.js';
import { registerLanguageRoutes, type LanguageRoutesOptions } from './languages/routes.js';
import { registerSettingsRoutes, type SettingsRoutesOptions } from './settings/routes.js';
import { registerChanges, type ChangesOptions } from './realtime/changes.js';
import { registerScreens, type ScreensOptions } from './screens/index.js';
import type { Config } from './config.js';
import type { PrismaClient } from './db.js';
import { pathnameOf } from './request-path.js';
import { AppError, registerErrorHandling } from './http-errors.js';
import { registerApiRateLimit, type ApiRateLimit } from './rate-limit.js';
import { healthRoutes, type DbCheck } from './routes/health.js';

declare module 'fastify' {
  interface FastifyInstance {
    /** Every registered route and whether it has a `guard()` onRequest hook (tests only read it). */
    routeTable: RouteInfo[];
  }
}
export interface RouteInfo {
  method: string;
  url: string;
  guarded: boolean;
}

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
function makeSerializeReq(resolver: ClientIpResolver) {
  return (req: FastifyRequest): Record<string, unknown> => {
    // Plain objects logged under a `req` key are passed through unchanged (redaction still applies).
    if (typeof req?.url !== 'string') return req as unknown as Record<string, unknown>;
    return {
      method: req.method,
      url: req.url.split('?')[0],
      host: req.host,
      // The attributed client IP, not the socket peer: behind Cloudflare that is the real client.
      remoteAddress: resolver(req),
      remotePort: req.socket?.remotePort,
    };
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
  /** Limits of the language import routes (tests). */
  languages?: LanguageRoutesOptions;
  /** Test seam of the settings routes (interleaving). */
  settings?: Pick<SettingsRoutesOptions, 'afterRead' | 'isolationLevel'>;
  /** Global limit of the authenticated API (tests); default 300 reads / 60 writes per minute per user. */
  apiRateLimit?: Partial<ApiRateLimit>;
  /**
   * Realtime (ADR 0012): `publish` is where 5.1b plugs the WebSocket registry in; the rest are
   * test seams (publish timing, first version, state cache size / TTL / gzip warning limit).
   */
  realtime?: ChangesOptions & {
    stateCache?: { max?: number; ttlMs?: number; gzipWarnBytes?: number };
  };
  /** Custom log destination (tests). */
  logStream?: { write(msg: string): void };
}

export async function buildApp(opts: BuildAppOptions): Promise<FastifyInstance> {
  const { config } = opts;
  // The single IP-resolution point (rate limits, journal, logs): real client behind Cloudflare
  // (3.4a), the trusted hop otherwise.
  const clientIp = createClientIpResolver({
    enabled: config.cloudflareMode,
    cidrs: config.cloudflareCidrs,
  });
  const app = Fastify({
    logger: {
      level: config.logLevel,
      serializers: { req: makeSerializeReq(clientIp) },
      redact: { paths: LOG_REDACT_PATHS, censor: '[Redacted]' },
      ...(opts.logStream ? { stream: opts.logStream } : {}),
    },
    bodyLimit: 1024 * 1024,
    // Same-host Nginx is the only trusted proxy hop. `CF-Connecting-IP` (when the origin is
    // behind Cloudflare) is handled separately by `clientIp`, not by Fastify's trustProxy.
    trustProxy: config.isProduction ? 'loopback' : false,
  });

  if (config.cloudflareCidrs.length > 0) {
    app.log.warn(
      'CLOUDFLARE_CIDRS overrides the built-in Cloudflare range list: make sure it is complete and current',
    );
  }
  if (config.isProduction && !config.cloudflareMode) {
    app.log.warn(
      'CLOUDFLARE_MODE is off in production: behind Cloudflare every client shares the edge IP (coarse rate limits, wrong journal IPs)',
    );
    // One-time hint when traffic from a Cloudflare range shows the flag was forgotten.
    const isCloudflare = createCloudflareMatcher(config.cloudflareCidrs);
    let warned = false;
    app.addHook('onRequest', async (req) => {
      if (!warned && isCloudflare(req.ip)) {
        warned = true;
        req.log.warn(
          'request from a Cloudflare address while CLOUDFLARE_MODE is off: set CLOUDFLARE_MODE=true',
        );
      }
    });
  }

  registerErrorHandling(app);

  // Only origin-form targets (`/path`) or `*` are served. An absolute-form request line is routed
  // like a path by the router but is invisible to every check that looks at the raw URL.
  app.addHook('onRequest', async (req) => {
    const target = req.raw.url ?? '';
    if (!target.startsWith('/') && target !== '*') {
      throw new AppError(400, 'bad_request', 'Некоректна адреса запиту');
    }
  });

  // Must stay ABOVE every route registration (onRoute only sees routes added after it).
  // Route table for the guard test: every route with whether it carries a `guard()` hook.
  const routeTable: RouteInfo[] = [];
  app.decorate('routeTable', routeTable);
  app.addHook('onRoute', (r) => {
    const hooks = ([] as unknown[]).concat(r.onRequest ?? []);
    for (const method of ([] as string[]).concat(r.method)) {
      routeTable.push({ method, url: r.url, guarded: hooks.some(isGuard) });
    }
  });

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
  app.addHook('onSend', async (req, reply) => {
    if (!reply.hasHeader('access-control-allow-origin')) {
      reply.removeHeader('access-control-allow-credentials');
    }
    // API answers (including errors and 404) must never be cached by Cloudflare or a browser;
    // routes that set their own Cache-Control keep it. The prefix check is case-sensitive on
    // purpose: Fastify routing is case-sensitive too, so `/API/x` is just a 404.
    if (
      (req.routeOptions?.url ?? pathnameOf(req.url)).startsWith('/api/') &&
      !reply.hasHeader('cache-control')
    ) {
      reply.header('cache-control', 'no-store');
    }
  });

  // Imported lazily so that tests which inject their own client (or mock the DB check) never
  // load the generated Prisma client or open a connection pool.
  const db = opts.db ?? (await import('./db.js')).prisma();
  // Before every route and before auth: tenantDb() and the screens module use `app.changes`.
  registerChanges(app, opts.realtime);
  const audit = createAuditWriter(db, app.log, opts.auth?.lockMs);
  registerAudit(app, { writer: audit, clientIp });

  await registerAuth(app, {
    config,
    db,
    clientIp,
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

  // After auth (it provides the cookie parser and the session lookup), before every admin route.
  await registerApiRateLimit(app, {
    clientIp: (req) => clientIp(req),
    ...(opts.apiRateLimit ? { limit: opts.apiRateLimit } : {}),
  });

  await registerAuditRoutes(app, db);
  await registerFloorRoutes(app, db);
  await registerAppearanceRoutes(app, db);
  await registerSettingsRoutes(app, db, opts.settings);
  await registerLanguageRoutes(app, db, opts.languages);
  await registerDoctorImportRoutes(app, db, opts.importRateLimit);
  await registerDoctorRoutes(app, db);
  await registerScreens(app, {
    db,
    clock: opts.clock ?? Date.now,
    log: app.log,
    // Buckets (pairing limits, same-network hint) use the IPv6 /64, not the single address.
    clientIp: (req) => ipBucketKey(clientIp(req)),
    ...(opts.screens ? { options: opts.screens } : {}),
    ...(opts.realtime?.stateCache ? { stateCache: opts.realtime.stateCache } : {}),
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
