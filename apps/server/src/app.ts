import cors, { type FastifyCorsOptionsDelegateCallback } from '@fastify/cors';
import helmet from '@fastify/helmet';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { registerAlerts, type AlertsOptions } from './alerts/index.js';
import { registerQueue, type QueueOptions } from './queue/index.js';
import { createAuditWriter, registerAudit } from './audit/index.js';
import {
  createClientIpResolver,
  createCloudflareHint,
  createCloudflareMatcher,
  ipBucketKey,
  type ClientIpResolver,
} from './client-ip.js';
import { clientErrorHandler } from './client-error.js';
import { registerPublicBranding } from './appearance/public-branding.js';
import { registerAppearanceRoutes } from './appearance/routes.js';
import { registerBoardBrandRoutes } from './appearance/board-brand.js';
import { registerLogoRoutes } from './logo/routes.js';
import { registerAuditRoutes } from './audit/routes.js';
import { registerUserRoutes } from './users/routes.js';
import { createRecipientLimiter, type RecipientLimiter } from './users/invitation-limits.js';
import { registerInvitationRoutes } from './users/invitation-routes.js';
import { registerAccessNotices, type AccessNotifier } from './jobs/access-notices.js';
import { registerOfflineNotices } from './jobs/offline-notices.js';
import { registerOfflineNotifyRoutes } from './jobs/offline-notify-routes.js';
import {
  createMailTransport,
  createRetryingTransport,
  MailDeliveryError,
  ReloadableMailTransport,
  retireTransport,
  SmtpTransport,
  type MailTransport,
  type RetryingTransport,
} from './mail/index.js';
import { resolveSmtp } from './platform/settings/consumers.js';
import { createSecretBoxFor } from './platform/settings/factory.js';
import type { SecretBox } from './platform/settings/secret-box.js';
import { createPlatformSettings } from './platform/settings/store.js';
import { isGuard, registerAuth, type AuthOptions } from './auth/index.js';
import { registerDoctorImportRoutes } from './doctors/import-routes.js';
import type { ImportRateLimit } from './user-limiter.js';
import { registerDoctorRoutes } from './doctors/routes.js';
import { registerFloorRoutes } from './floors/routes.js';
import { registerLanguageRoutes, type LanguageRoutesOptions } from './languages/routes.js';
import { registerSettingsRoutes, type SettingsRoutesOptions } from './settings/routes.js';
import { ownHostsOf, type SupportContact } from '@medtablo/shared';
import { registerAccessMode } from './access-mode.js';
import { registerEmailVerifiedGate } from './auth/email-gate.js';
import { registerSwitcher } from './switcher/routes.js';
import { DEFAULT_SCHEDULE } from './platform/status/transitions.js';
import { registerAccessStatusJob, type AccessStatusJobOptions } from './jobs/access-status.js';
import { registerPlatform, type PlatformOptions } from './platform/index.js';
import { platformGuardRoles } from './platform/guard.js';
import { isPlatformRequest } from './platform/csrf.js';
import { registerAlertSettingsRoutes } from './settings/alerts-routes.js';
import { registerQueueSettingsRoutes } from './settings/queue-routes.js';
import { registerTickerSettingsRoutes } from './settings/ticker-routes.js';
import { registerEmbedSettingsRoutes } from './settings/embed-routes.js';
import {
  createHeadersTransport,
  createProbeGate,
  type HeadersTransport,
  type ProbeGate,
} from './settings/embed-probe.js';
import { DEV_POLICY, STRICT_POLICY } from './queue/ssrf.js';
import { registerChanges, type ChangesOptions } from './realtime/changes.js';
import { DEFAULT_WS_LIMITS, type WsLimits } from './realtime/limits.js';
import { createRegistry, type Registry } from './realtime/registry.js';
import { registerRealtime, registerWebsocketPlugin } from './realtime/ws-player.js';
import type { ScreenAuth } from './screens/screen-auth.js';
import { registerAndroidRoutes } from './apk/android-routes.js';
import { createApkStore } from './apk/store.js';
import { registerScreens, type ScreensOptions } from './screens/index.js';
import { accessChanged } from './access-mode-options.js';
import { gateAlertsByAccess } from './screens/alert-gate.js';
import { createEntitlements } from './platform/entitlements/index.js';
import type { Config } from './config.js';
import type { PrismaClient } from './db.js';
import { pathnameOf } from './request-path.js';
import { AppError, errorBody, registerErrorHandling } from './http-errors.js';
import { registerApiRateLimit, type ApiRateLimit } from './rate-limit.js';
import { registerMonitoring, type MonitoringOptions } from './monitoring/index.js';
import { registerZoneHeaders } from './security-headers.js';
import { healthRoutes, type DbCheck } from './routes/health.js';
import { registerMailTemplateRoutes } from './mail/template-routes.js';
import { registerHelpRoutes } from './support/help-routes.js';
import { registerSupportRoutes } from './support/routes.js';
import { registerFieldSchemaRoutes } from './field-schemas/routes.js';
import { registerEducationRoutes } from './education/routes.js';
import { registerSportRoutes } from './sport/routes.js';
import { registerCultureRoutes } from './culture/routes.js';
import { registerTransportRoutes } from './transport/routes.js';
import { registerApiKeyRoutes } from './public-api/keys-routes.js';
import { registerPublicApi } from './public-api/routes.js';
import { createPublicApi } from './public-api/service.js';
import { registerWidgetKeyRoutes } from './widget/keys-routes.js';
import { registerPublicWidget } from './widget/routes.js';
import { createWidgetService } from './widget/service.js';
import { readWidgetShell } from './widget/shell.js';

declare module 'fastify' {
  interface FastifyInstance {
    /** Every registered route and whether it has a guard onRequest hook (tests only read it). */
    routeTable: RouteInfo[];
    /** The WebSocket registry (ADR 0012): `closeScreen`, `closeOrganization`, stats. */
    realtime: Registry;
    /** Outgoing mail (ADR 0022): SMTP when configured, the console transport otherwise. */
    mailTransport: MailTransport;
    accessNotifier: AccessNotifier;
    /** Invitations per recipient address and day, shared by the cabinet and the platform. */
    invitationRecipients: RecipientLimiter;
  }
}
export interface RouteInfo {
  method: string;
  url: string;
  guarded: boolean;
  /** Set for routes behind `platformGuard()`: the platform roles that may call them. */
  platformRoles?: readonly string[];
}

const SENSITIVE_KEYS = [
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'password',
  'passwordHash',
  'currentPassword',
  'newPassword',
  'totpSecret',
  'totpSecretEnc',
  'token',
  'tokenHash',
  'apiKey',
  'key',
  'secret',
  'botToken',
  'TELEGRAM_BOT_TOKEN',
];

/** Fields that must never reach the logs: at the top level, up to 3 levels deep, and in req/res headers. */
export const LOG_REDACT_PATHS = SENSITIVE_KEYS.flatMap((k) =>
  ['', '*', '*.*', '*.*.*', 'req.headers', 'res.headers'].map((prefix) =>
    prefix === '' ? `["${k}"]` : `${prefix}["${k}"]`,
  ),
);

/** The path without the query string and without the logo address, which is its own access key. */
const loggedPath = (url: string): string =>
  url
    .split('?')[0]!
    .replace(/(\/api\/player\/logo\/).+/i, '$1[Redacted]')
    .replace(/(\/widget\/wk_)[A-Za-z0-9_-]{18}/i, '$1[Redacted]');

/** Request serializer without the query string (it may carry a screen token). */
function makeSerializeReq(resolver: ClientIpResolver) {
  return (req: FastifyRequest): Record<string, unknown> => {
    // Plain objects logged under a `req` key are passed through unchanged (redaction still applies).
    if (typeof req?.url !== 'string') return req as unknown as Record<string, unknown>;
    return {
      method: req.method,
      url: loggedPath(req.url),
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
  /** Ticker writes per window (test seam; default 10 a minute). */
  tickerRateLimit?: ImportRateLimit;
  /** The block with a foreign page (ADR 0029): the header probe and its limits (test seams). */
  embed?: { transport?: HeadersTransport; gate?: ProbeGate; rateLimit?: ImportRateLimit };
  /** Per-user limit of the operations that hash a password (tests); default 10 per minute. */
  passwordRateLimit?: ImportRateLimit;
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
    /** WebSocket limits and timings (tests). */
    ws?: Partial<WsLimits>;
    /** Test seam: wraps the screen authentication of the WebSocket (delays, failures). */
    wrapScreenAuth?: (real: ScreenAuth) => ScreenAuth;
  };
  /** Alerts service (6.1): client / autostart seams for tests. */
  alerts?: AlertsOptions;
  /** Test seam (ADR 0048): the box of the platform settings; null = production without a master key. */
  settingsBox?: SecretBox | null;
  /** Queue integration (7.x): fetcher / policy / autostart seams for tests. */
  queue?: QueueOptions;
  /** Superadmin API: limits and extra route modules (tests). */
  platform?: PlatformOptions;
  /** Branded sign-in page (СА-17): limit and timing floors (tests). */
  branding?: { perMinute?: number; minAnswerMs?: number; clinicMinFailureMs?: number };
  /** Monitoring and its notifications (СА-7): notifier and autostart seams. */
  monitoring?: MonitoringOptions;
  /** Daily access status job (ДП-3): schedule and autostart seams. */
  accessStatus?: AccessStatusJobOptions;
  /** Mail (ADR 0022): a transport instead of the configured one, and the floor of a reset answer (tests). */
  mail?: {
    transport?: MailTransport;
    resetMinMs?: number;
    /** How long a replaced SMTP retry queue lives on (tests). */
    oldTransportStopMs?: number;
    /** Limit of the saves and previews of mail texts per clinic (tests). */
    templateRate?: { max: number; windowMs: number };
  };
  /** The website widget (ADR 0040): the built page instead of the one found on disk (tests). */
  widget?: { shell?: string };
  /** The public API (ADR 0043): lower limits for tests. */
  publicApi?: { rate?: { address?: number; failures?: number; key?: number } };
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
    // Default handler logs the peer's raw bytes at trace; ours logs the error code only.
    clientErrorHandler,
    // `onBadUrl` (an invalid percent-escape) answers WITHOUT running any hook, so the WebSocket
    // plugin never gets to close an upgraded socket: drop it here (defence in depth, the
    // `upgrade` listener of registerWebsocketPlugin already destroys such requests).
    frameworkErrors: (err, req, reply) => {
      const res = reply as FastifyReply;
      if (req.raw.headers.upgrade) {
        req.raw.socket.destroy();
        return;
      }
      if (err.code === 'FST_ERR_BAD_URL') {
        void res.status(400).send(errorBody('bad_request', 'Некоректна адреса запиту'));
        return;
      }
      void res.send(err);
    },
    // Same-host Nginx is the only trusted proxy hop. `CF-Connecting-IP` (when the origin is
    // behind Cloudflare) is handled separately by `clientIp`, not by Fastify's trustProxy.
    trustProxy: config.isProduction ? 'loopback' : false,
  });

  const wsLimits = { ...DEFAULT_WS_LIMITS, ...opts.realtime?.ws };
  const registry = createRegistry({
    maxBufferedBytes: wsLimits.maxBufferedBytes,
    maxMissedPongs: wsLimits.maxMissedPongs,
    perScreen: wsLimits.perScreen,
    closeGraceMs: wsLimits.closeGraceMs,
  });
  app.decorate('realtime', registry);
  // First of all the hooks: the WebSocket plugin must see every request before any hook can refuse
  // it (see registerWebsocketPlugin).
  await registerWebsocketPlugin(app, { registry, limits: wsLimits });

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
    app.addHook('onRequest', createCloudflareHint(isCloudflare));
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
  // Route table for the guard tests: every route with whether it carries `guard()` (client) or
  // `platformGuard()` (superadmin).
  const routeTable: RouteInfo[] = [];
  app.decorate('routeTable', routeTable);
  app.addHook('onRoute', (r) => {
    const hooks = ([] as unknown[]).concat(r.onRequest ?? []);
    for (const method of ([] as string[]).concat(r.method)) {
      const platformRoles = hooks.map(platformGuardRoles).find((roles) => roles !== undefined);
      routeTable.push({
        method,
        url: r.url,
        guarded: platformRoles !== undefined || hooks.some(isGuard),
        ...(platformRoles ? { platformRoles } : {}),
      });
    }
  });

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: { defaultSrc: ["'self'"], frameAncestors: ["'none'"], objectSrc: ["'none'"] },
    },
    hsts: config.isProduction ? { maxAge: 15552000, includeSubDomains: true } : false,
  });

  registerZoneHeaders(app, config);

  const corsDelegator: FastifyCorsOptionsDelegateCallback = (req, done) => {
    const { origin } = req.headers;
    done(null, {
      // Exact allow-list only; an empty list means no cross-origin access at all. Never a
      // wildcard. The superadmin API is same-origin only (ADR 0017).
      origin:
        origin !== undefined && config.corsOrigins.includes(origin) && !isPlatformRequest(req),
      credentials: true, // sent only together with an allowed Origin
      methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
    });
  };
  await app.register(cors, { delegator: corsDelegator });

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
  registerChanges(app, {
    ...opts.realtime,
    // The 5.1a publisher sink: fan-out to the sockets of the organization (then the test hook).
    publish: (organizationId, version) => {
      registry.publish(organizationId, version);
      opts.realtime?.publish?.(organizationId, version);
    },
  });
  const audit = createAuditWriter(db, app.log, opts.auth?.lockMs);
  // Hostnames the board may never frame (ADR 0029): the origins of this very deployment. The first one
  // that is PUBLIC_URL is the board host (the page that frames the foreign one).
  const embedOwn = ownHostsOf([
    config.publicUrl,
    config.cabinetOrigin,
    ...config.platformOrigins,
    ...config.corsOrigins,
  ]);
  registerAudit(app, { writer: audit, clientIp });
  // Before the screens module: the player state reads the alert block from it.
  // СА-12 (ADR 0048): settings of the platform. Loaded before the consumers start; a database that
  // cannot be read now leaves the environment in charge (the cache is refreshed on the next change).
  const platformSettings = createPlatformSettings({
    db,
    box: opts.settingsBox !== undefined ? opts.settingsBox : createSecretBoxFor(config),
    log: app.log,
  });
  if (config.platformSecretsKeyDerived) {
    // Once per start: the secrets of the settings are sealed with a key made from a development secret.
    app.log.warn(
      'PLATFORM_SECRETS_KEY is not set: a development key derived from PLATFORM_KEY_SECRET is used (never in production)',
    );
  }
  await platformSettings.load().catch((err: unknown) => {
    app.log.warn({ err: (err as Error).name }, 'platform settings could not be read at start');
  });
  registerAlerts(app, {
    config,
    db,
    audit,
    settings: platformSettings,
    ...(opts.alerts ? { options: opts.alerts } : {}),
  });
  // Before the screens module too: the player state reads the queue block from it.
  registerQueue(app, { config, db, ...(opts.queue ? { options: opts.queue } : {}) });

  const baseTransport = opts.mail?.transport ?? createMailTransport(config, app.log);
  // Real mail only: repeats of temporary failures. Registered before auth, so on close it runs
  // after the background reset work (onClose hooks run in reverse order).
  const retryings: RetryingTransport[] = [];
  const withRetries = (base: MailTransport): MailTransport => {
    if (!(base instanceof SmtpTransport)) return base;
    const retrying = createRetryingTransport(base, { log: app.log });
    retryings.push(retrying);
    return retrying;
  };
  app.addHook('onClose', async () => {
    await Promise.all(retryings.map((r) => r.stop()));
  });
  const envTransport = withRetries(baseTransport);
  let mailTransport: MailTransport = envTransport;
  if (!opts.mail?.transport) {
    // СА-12: the SMTP server of the superadmin settings wins over SMTP_* and is picked up live,
    // but only after it has been tried (connect and sign in): a refused one never replaces a
    // working one, and the page says why.
    const reloadable = new ReloadableMailTransport(envTransport);
    let active = '';
    let activeRetrying: RetryingTransport | null = null;
    const retireAfterMs = opts.mail?.oldTransportStopMs ?? 35 * 60_000;
    const reload = async (): Promise<void> => {
      const platformSmtp = resolveSmtp(platformSettings, undefined, (key) =>
        app.log.warn(
          { key },
          'platform settings: a stored secret does not open, SMTP_* stays in use',
        ),
      );
      const key = platformSmtp ? JSON.stringify(platformSmtp) : '';
      if (key === active && platformSettings.mailStatus.state !== 'failed') return;
      if (!platformSmtp) {
        if (activeRetrying) retireTransport(retryings, activeRetrying, retireAfterMs);
        activeRetrying = null;
        active = '';
        reloadable.swap(envTransport);
        platformSettings.mailStatus = { state: 'env' };
        return;
      }
      if (key === active) {
        platformSettings.mailStatus = { state: 'platform' };
        return;
      }
      const candidate = new SmtpTransport(platformSmtp, { isProduction: config.isProduction });
      try {
        await candidate.verify();
      } catch (err) {
        candidate.close();
        const code = err instanceof MailDeliveryError ? err.code : 'EUNKNOWN';
        platformSettings.mailStatus = { state: 'failed', code };
        app.log.warn(
          { code },
          'platform settings: the saved SMTP server was refused, the previous one stays',
        );
        return;
      }
      const next = withRetries(candidate);
      if (activeRetrying) retireTransport(retryings, activeRetrying, retireAfterMs);
      activeRetrying = next as RetryingTransport;
      active = key;
      reloadable.swap(next);
      platformSettings.mailStatus = { state: 'platform' };
    };
    // One at a time, in the order of the changes.
    let chain: Promise<void> = Promise.resolve();
    const schedule = (): Promise<void> =>
      (chain = chain.then(reload).catch((err: unknown) => {
        app.log.warn({ err: (err as Error).name }, 'platform settings: mail reload failed');
      }));
    void schedule();
    platformSettings.onChange(schedule);
    mailTransport = reloadable;
  }
  app.decorate('mailTransport', mailTransport);
  app.decorate('invitationRecipients', createRecipientLimiter(opts.clock ?? Date.now));

  await registerAuth(app, {
    config,
    db,
    clientIp,
    audit,
    transport: mailTransport,
    mailLimiter: app.invitationRecipients,
    clock: opts.clock ?? Date.now,
    ...(opts.mail?.resetMinMs === undefined ? {} : { resetMinMs: opts.mail.resetMinMs }),
    // With a mocked DB check and no injected client there is no database to purge.
    options: {
      purgeOnStart: !(opts.checkDb && !opts.db),
      ...(opts.clock ? { clock: opts.clock } : {}),
      ...(opts.branding?.clinicMinFailureMs === undefined
        ? {}
        : { clinicMinFailureMs: opts.branding.clinicMinFailureMs }),
      ...opts.auth,
      onEvent: async (e) => {
        await audit.onAuthEvent(e);
        await opts.auth?.onEvent?.(e);
      },
    },
  });

  const accessSchedule = {
    graceDays: opts.accessStatus?.graceDays ?? DEFAULT_SCHEDULE.graceDays,
    autoCloseAfterDays:
      opts.accessStatus?.autoCloseAfterDays ?? DEFAULT_SCHEDULE.autoCloseAfterDays,
  };
  const supportContact: SupportContact | undefined =
    config.supportEmail || config.supportPhone
      ? {
          ...(config.supportEmail ? { email: config.supportEmail } : {}),
          ...(config.supportPhone ? { phone: config.supportPhone } : {}),
        }
      : undefined;
  // The mail may be set in the superadmin while the server runs: the jobs ask at every run.
  const smtpAvailable = () => resolveSmtp(platformSettings, config.smtp) !== undefined;
  // Before the platform routes: a manual change of an access status writes to the clinic.
  app.decorate(
    'accessNotifier',
    registerAccessNotices(app, {
      config,
      smtpAvailable,
      db,
      transport: mailTransport,
      clock: opts.clock ?? Date.now,
      graceDays: accessSchedule.graceDays,
      autoCloseAfterDays: accessSchedule.autoCloseAfterDays,
      ...(supportContact ? { support: supportContact } : {}),
      cabinetUrl: config.publicUrl ? `${config.publicUrl}${config.cabinetBasePath}/` : undefined,
    }),
  );

  // After auth (cookie parser), before the global limit: the platform scope has its own limits.
  // Features add their routes in platform/modules.ts, not here.
  await registerPlatform(app, {
    config,
    db,
    clock: opts.clock ?? Date.now,
    clientIp: (req) => clientIp(req),
    purgeOnStart: !(opts.checkDb && !opts.db),
    settings: platformSettings,
    ...(opts.platform ? { options: opts.platform } : {}),
  });

  // After auth (it provides the cookie parser and the session lookup), before every admin route.
  await registerApiRateLimit(app, {
    clientIp: (req) => clientIp(req),
    ...(opts.apiRateLimit ? { limit: opts.apiRateLimit } : {}),
  });

  // Before every client route: the read-only cabinet of a suspended or closed access (ADR 0021).
  registerAccessMode(app, {
    db,
    clock: opts.clock ?? Date.now,
    schedule: accessSchedule,
    ...(supportContact ? { support: supportContact } : {}),
  });
  registerEmailVerifiedGate(app, { config, db });
  registerSwitcher(app, { db });
  const accessJob = registerAccessStatusJob(app, {
    config,
    db,
    options: {
      ...opts.accessStatus,
      ...accessSchedule,
      // A status change can turn the alerts of the boards on or off (closed): new state version.
      onChanged: (id) => {
        void accessChanged(app, id);
      },
    },
  });

  await registerAuditRoutes(app, db);
  await registerUserRoutes(app, db, (req) => clientIp(req), opts.passwordRateLimit);
  await registerInvitationRoutes(app, {
    config,
    db,
    transport: mailTransport,
    clock: opts.clock ?? Date.now,
    ...(opts.passwordRateLimit ? { rate: opts.passwordRateLimit } : {}),
  });
  registerMailTemplateRoutes(app, {
    db,
    ...(opts.mail?.templateRate ? { rate: opts.mail.templateRate } : {}),
  });
  await registerFloorRoutes(app, db);
  await registerAppearanceRoutes(app, db);
  registerPublicBranding(app, {
    db,
    clock: opts.clock ?? Date.now,
    clientIp: (req) => ipBucketKey(clientIp(req)),
    ...opts.branding,
  });
  await registerBoardBrandRoutes(app, { db, clock: opts.clock ?? Date.now });
  await registerLogoRoutes(app, {
    db,
    clock: opts.clock ?? Date.now,
    clientIp: (req) => ipBucketKey(clientIp(req)),
  });
  await registerSettingsRoutes(app, db, opts.settings);
  await registerAlertSettingsRoutes(app, db, (req) => clientIp(req));
  await registerQueueSettingsRoutes(app, db, opts.clock ?? Date.now);
  await registerTickerSettingsRoutes(app, db, {
    clientIp: (req) => ipBucketKey(clientIp(req)),
    ...(opts.tickerRateLimit ? { rateLimit: opts.tickerRateLimit } : {}),
  });
  await registerEmbedSettingsRoutes(app, db, {
    own: embedOwn,
    boardHost: ownHostsOf([config.publicUrl])[0] ?? '',
    audit,
    clientIp,
    // The local mode (QUEUE_ALLOW_LOCAL, never in production) lets the probe reach loopback, as the queue.
    transport:
      opts.embed?.transport ??
      createHeadersTransport({ policy: config.queueAllowLocal ? DEV_POLICY : STRICT_POLICY }),
    gate: opts.embed?.gate ?? createProbeGate(),
    ...(opts.clock ? { clock: opts.clock } : {}),
    ...(opts.embed?.rateLimit ? { rateLimit: opts.embed.rateLimit } : {}),
  });
  await registerLanguageRoutes(app, db, opts.languages);
  await registerDoctorImportRoutes(app, db, opts.importRateLimit);
  await registerDoctorRoutes(app, db);
  // The schedule widget for a clinic's own website (ADR 0040).
  const widgetEntitlements = createEntitlements({ db, clock: opts.clock ?? Date.now });
  // Letters about screens that went offline (КК-5, ADR 0046).
  registerOfflineNotifyRoutes(app, {
    db,
    mailConfigured: smtpAvailable,
  });
  // Support requests and the help of the cabinet (КК-7, ADR 0047).
  registerSupportRoutes(app, { db, clock: opts.clock ?? Date.now });
  registerHelpRoutes(app, { db });
  // Field schemas of the products and the own fields of the clinic (СФ-1, ADR 0049).
  registerFieldSchemaRoutes(app, { db });
  // The timetable of a school or a university (ADR 0051).
  registerEducationRoutes(app, {
    db,
    entitlements: widgetEntitlements,
    ...(opts.importRateLimit ? { importRateLimit: opts.importRateLimit } : {}),
  });
  // The trainings and sections of a sports club (ADR 0052).
  registerSportRoutes(app, {
    db,
    entitlements: widgetEntitlements,
    ...(opts.importRateLimit ? { importRateLimit: opts.importRateLimit } : {}),
  });
  // The events and shows of a cultural venue (ADR 0053).
  registerCultureRoutes(app, {
    db,
    entitlements: widgetEntitlements,
    clock: opts.clock ?? Date.now,
    ...(opts.importRateLimit ? { importRateLimit: opts.importRateLimit } : {}),
  });
  // The departures of a station or a stop (ADR 0054).
  registerTransportRoutes(app, {
    db,
    entitlements: widgetEntitlements,
    clock: opts.clock ?? Date.now,
    ...(opts.importRateLimit ? { importRateLimit: opts.importRateLimit } : {}),
  });
  registerOfflineNotices(app, {
    config,
    smtpAvailable,
    db,
    transport: mailTransport,
    entitlements: widgetEntitlements,
    clock: opts.clock ?? Date.now,
    cabinetUrl: config.publicUrl ? `${config.publicUrl}${config.cabinetBasePath}/` : undefined,
  });
  const widgets = createWidgetService({
    db,
    entitlements: widgetEntitlements,
    versions: app.changes.versions,
    clock: opts.clock ?? Date.now,
  });
  registerWidgetKeyRoutes(app, {
    db,
    entitlements: widgetEntitlements,
    service: widgets,
    clock: opts.clock ?? Date.now,
    own: embedOwn,
    publicUrl: config.publicUrl,
  });
  registerPublicWidget(app, {
    service: widgets,
    shell: opts.widget?.shell ?? readWidgetShell(),
    clock: opts.clock ?? Date.now,
    clientIp: (req) => ipBucketKey(clientIp(req)),
  });
  // The read-only API key of an organization (P6.7, ADR 0043).
  const publicApi = createPublicApi({
    db,
    entitlements: widgetEntitlements,
    clock: opts.clock ?? Date.now,
  });
  registerApiKeyRoutes(app, {
    db,
    entitlements: widgetEntitlements,
    clock: opts.clock ?? Date.now,
    publicUrl: config.publicUrl,
  });
  registerPublicApi(app, {
    service: publicApi,
    clock: opts.clock ?? Date.now,
    clientIp: (req) => ipBucketKey(clientIp(req)),
    ...(opts.publicApi?.rate ? { rate: opts.publicApi.rate } : {}),
  });
  const screenAuth = await registerScreens(app, {
    db,
    alerts: gateAlertsByAccess(
      app.alerts,
      createEntitlements({ db, clock: opts.clock ?? Date.now }),
      app.log,
      opts.clock ?? Date.now,
      supportContact,
    ),
    queue: app.queue,
    embedOwn,
    clock: opts.clock ?? Date.now,
    log: app.log,
    // Buckets (pairing limits, same-network hint) use the IPv6 /64, not the single address.
    clientIp: (req) => ipBucketKey(clientIp(req)),
    ...(opts.screens ? { options: opts.screens } : {}),
    ...(opts.realtime?.stateCache ? { stateCache: opts.realtime.stateCache } : {}),
    // A mocked database check without a client means there is no database to read.
    warmKnown: !(opts.checkDb && !opts.db),
    authConcurrency: wsLimits.authConcurrency,
  });

  // Android OTA (ADR 0025): screen-token routes, off when APK_STORAGE_DIR is not set.
  registerAndroidRoutes(app, {
    db,
    store: config.apkStorageDir ? createApkStore(config.apkStorageDir) : null,
    clock: opts.clock ?? Date.now,
    clientIp: (req) => ipBucketKey(clientIp(req)),
  });

  // GET /ws/player: public route with its own authentication (first message), see ws-player.ts.
  await registerRealtime(app, {
    config,
    clientIp,
    screenAuth: opts.realtime?.wrapScreenAuth
      ? opts.realtime.wrapScreenAuth(screenAuth)
      : screenAuth,
    registry,
    versions: app.changes.versions,
    clock: opts.clock ?? Date.now,
    limits: wsLimits,
  });

  const checkDb = opts.checkDb ?? (await defaultDbCheck());
  registerMonitoring(app, {
    config,
    db,
    checkDb,
    dbTimeoutMs: opts.dbCheckTimeoutMs ?? 2500,
    accessJob: () => accessJob.snapshot(),
    alerts: () => app.alerts.health(),
    clock: opts.clock ?? Date.now,
    ...(opts.monitoring ? { options: opts.monitoring } : {}),
  });
  await app.register(healthRoutes, {
    checkDb,
    timeoutMs: opts.dbCheckTimeoutMs ?? 2500,
    accessJob: () => accessJob.snapshot(),
    alerts: () => app.alerts.health(),
  });

  return app;
}

async function defaultDbCheck(): Promise<DbCheck> {
  const { prisma } = await import('./db.js');
  return async () => {
    await prisma().$queryRaw`select 1`;
  };
}
