import { randomBytes } from 'node:crypto';
import { z } from 'zod';

const MIN_SECRET_LENGTH = 32;

function isBareOrigin(v: string): boolean {
  try {
    const u = new URL(v);
    return (u.protocol === 'http:' || u.protocol === 'https:') && u.origin === v;
  } catch {
    return false;
  }
}

const origin = z
  .string()
  .refine(
    isBareOrigin,
    'must be a bare http(s) origin (scheme://host[:port], no path, no wildcard)',
  );

/** alerts.in.ua token: printable ASCII only (it goes into a header). Never logged or returned. */
const TOKEN_SHAPE = /^[\x21-\x7e]{8,512}$/;
export const DEFAULT_ALERTS_API_BASE = 'https://api.alerts.in.ua';
const ALERTS_API_HOST = 'api.alerts.in.ua';

const boolEnv = z
  .string()
  .default('')
  .transform((v) => v.trim().toLowerCase())
  .pipe(z.enum(['', 'true', 'false'], { message: 'must be "true" or "false"' }))
  .transform((v) => v === 'true');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  HOST: z.string().min(1).optional(),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: z.string().min(1).optional(),
  SESSION_SECRET: z
    .string()
    .min(MIN_SECRET_LENGTH, `SESSION_SECRET must be at least ${MIN_SECRET_LENGTH} characters`)
    .optional(),
  // Public origin of the admin UI (same-origin deployments); also accepted by the CSRF Origin check.
  PUBLIC_URL: origin.optional(),
  // Comma-separated list of exact origins. Wildcards are rejected.
  CORS_ORIGINS: z
    .string()
    .default('')
    .transform((v) =>
      v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    )
    .pipe(z.array(origin)),
  // Cloudflare in front of the origin (task 3.4a): trust `CF-Connecting-IP` only when the
  // connection comes from a Cloudflare range. `false` everywhere except behind Cloudflare.
  CLOUDFLARE_MODE: boolEnv.optional(),
  // Optional comma-separated CIDR override of the embedded Cloudflare list (see
  // cloudflare-ranges.ts). Empty/unset = use the embedded, versioned default.
  CLOUDFLARE_CIDRS: z
    .string()
    .default('')
    .transform((v) =>
      v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    )
    .pipe(z.array(z.string().min(1))),
  // alerts.in.ua (task 6.1): the token is a secret of the server; the base URL is fixed
  // configuration (a test points it at a local fake), never user input.
  ALERTS_TOKEN: z.string().optional(),
  ALERTS_API_BASE: origin.optional(),
  /** Production only: allows a base URL other than api.alerts.in.ua (a mirror, a proxy). */
  ALERTS_API_BASE_ALLOW_CUSTOM: boolEnv,
  // Queue integration (task 7.1, ADR 0014): secret that encrypts the clinics' queue API keys at
  // rest. Not the session secret in production: rotating one must not destroy the other.
  QUEUE_KEY_SECRET: z
    .string()
    .min(MIN_SECRET_LENGTH, `QUEUE_KEY_SECRET must be at least ${MIN_SECRET_LENGTH} characters`)
    .optional(),
  // Previous value of QUEUE_KEY_SECRET during a rotation: keys saved under it still open and are
  // re-encrypted with the current secret on the next save of the queue settings.
  QUEUE_KEY_SECRET_PREVIOUS: z
    .string()
    .min(
      MIN_SECRET_LENGTH,
      `QUEUE_KEY_SECRET_PREVIOUS must be at least ${MIN_SECRET_LENGTH} characters`,
    )
    .optional(),
  // Explicit opt-in for a developer machine / tests: the queue URL may be http and point at
  // loopback (the dev mock lives on this server), the dev mock is registered, and the key vault may
  // fall back to SESSION_SECRET. Never allowed in production.
  QUEUE_ALLOW_LOCAL: boolEnv,
  // Production: ports the queue URL may use (comma-separated). Default 443 only.
  QUEUE_ALLOWED_PORTS: z
    .string()
    .default('')
    .transform((v) =>
      v
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean),
    )
    .pipe(z.array(z.string().regex(/^\d{1,5}$/)).max(10)),
  // Dev mock only: the Bearer key it accepts.
  QUEUE_MOCK_KEY: z.string().min(8).max(200).optional(),
});

export interface Config {
  nodeEnv: 'development' | 'test' | 'production';
  isProduction: boolean;
  port: number;
  host: string;
  logLevel: string;
  databaseUrl: string | undefined;
  sessionSecret: string;
  /** True when no SESSION_SECRET was given and a random per-process one is in use (dev only). */
  sessionSecretIsEphemeral: boolean;
  corsOrigins: string[];
  /** Public origin of the app, if configured. */
  publicUrl: string | undefined;
  /** True when the origin is behind Cloudflare and `CF-Connecting-IP` must be trusted. */
  cloudflareMode: boolean;
  /** CIDR override of the Cloudflare list; empty = the embedded default list. */
  cloudflareCidrs: string[];
  /** alerts.in.ua token; undefined = not set or malformed (the alerts service reports `no_token`). */
  alertsToken: string | undefined;
  /** True when ALERTS_TOKEN was set but is not a usable header value (ignored, a warning is logged). */
  alertsTokenMalformed: boolean;
  /** Base URL of the alerts API (origin, https in production). */
  alertsApiBase: string;
  /**
   * Secret for the encryption of queue API keys. Only with QUEUE_ALLOW_LOCAL=true does it fall
   * back to the session secret; otherwise without QUEUE_KEY_SECRET a key cannot be stored
   * (polling without a key still works).
   */
  queueKeySecret: string | undefined;
  queueKeySecretPrevious: string | undefined;
  /** Soft SSRF policy, dev mock, session-secret vault fallback: only with QUEUE_ALLOW_LOCAL=true. */
  queueAllowLocal: boolean;
  /** null = any port (local mode); otherwise the allowed ports of the queue URL. */
  queueAllowedPorts: number[] | null;
  queueMockKey: string | undefined;
}

/** Validates the environment. Throws a readable error (never prints secret values). */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // Empty strings (e.g. `PORT=` in a unit file) count as unset.
  const cleaned = Object.fromEntries(
    Object.entries(env).filter(([, v]) => v !== undefined && v !== ''),
  );
  const parsed = schema.safeParse(cleaned);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `${i.path.join('.') || '(env)'}: ${i.message}`);
    throw new Error(`Invalid environment configuration:\n${lines.join('\n')}`);
  }
  const e = parsed.data;
  const isProduction = e.NODE_ENV === 'production';
  if (isProduction) {
    const missing = (['DATABASE_URL', 'SESSION_SECRET', 'PUBLIC_URL'] as const).filter(
      (k) => !e[k],
    );
    if (missing.length > 0) {
      throw new Error(
        `Missing required environment variables in production: ${missing.join(', ')}`,
      );
    }
  }
  // Trace logs every parsed frame and request detail (headers, socket events): never in production
  // (log volume, and request data that must not be stored). Refusing to start beats clamping
  // silently: the operator learns it from the first line of the unit's output.
  if (isProduction && e.LOG_LEVEL === 'trace') {
    throw new Error(
      'Invalid environment configuration:\nLOG_LEVEL: "trace" is not allowed in production (use "debug" at most)',
    );
  }
  if (isProduction && e.QUEUE_ALLOW_LOCAL) {
    throw new Error(
      'Invalid environment configuration:\nQUEUE_ALLOW_LOCAL: not allowed in production',
    );
  }
  const rawToken = e.ALERTS_TOKEN?.trim();
  const alertsApiBase = e.ALERTS_API_BASE ?? DEFAULT_ALERTS_API_BASE;
  if (isProduction && !alertsApiBase.startsWith('https://')) {
    throw new Error(
      'Invalid environment configuration:\nALERTS_API_BASE: must be https in production',
    );
  }
  // The token goes to this host: in production only the real API unless the operator opts in.
  if (
    isProduction &&
    !e.ALERTS_API_BASE_ALLOW_CUSTOM &&
    new URL(alertsApiBase).hostname !== ALERTS_API_HOST
  ) {
    throw new Error(
      `Invalid environment configuration:\nALERTS_API_BASE: must be ${ALERTS_API_HOST} in production (set ALERTS_API_BASE_ALLOW_CUSTOM=true to override)`,
    );
  }
  const sessionSecret = e.SESSION_SECRET ?? randomBytes(32).toString('hex');
  return {
    nodeEnv: e.NODE_ENV,
    isProduction,
    port: e.PORT,
    // Production sits behind Nginx on the same machine: never listen on all interfaces by default.
    host: e.HOST ?? (isProduction ? '127.0.0.1' : '0.0.0.0'),
    logLevel: e.LOG_LEVEL,
    databaseUrl: e.DATABASE_URL,
    // Without a secret (dev/test only; production is rejected above) use a random per-process one:
    // never a fixed, publicly known value. Sessions then do not survive a restart.
    sessionSecret,
    sessionSecretIsEphemeral: !e.SESSION_SECRET,
    corsOrigins: e.CORS_ORIGINS,
    publicUrl: e.PUBLIC_URL,
    cloudflareMode: e.CLOUDFLARE_MODE ?? false,
    cloudflareCidrs: e.CLOUDFLARE_CIDRS,
    alertsToken: rawToken && TOKEN_SHAPE.test(rawToken) ? rawToken : undefined,
    alertsTokenMalformed: Boolean(rawToken) && !TOKEN_SHAPE.test(rawToken ?? ''),
    alertsApiBase,
    queueKeySecret: e.QUEUE_KEY_SECRET ?? (e.QUEUE_ALLOW_LOCAL ? sessionSecret : undefined),
    queueKeySecretPrevious: e.QUEUE_KEY_SECRET_PREVIOUS,
    queueAllowLocal: e.QUEUE_ALLOW_LOCAL,
    queueAllowedPorts: e.QUEUE_ALLOW_LOCAL
      ? null
      : e.QUEUE_ALLOWED_PORTS.length > 0
        ? e.QUEUE_ALLOWED_PORTS.map(Number)
        : [443],
    queueMockKey: e.QUEUE_MOCK_KEY,
  };
}
