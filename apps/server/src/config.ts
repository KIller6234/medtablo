import { createHash, randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod';
import { compileCidrMatcher, parseAddress } from './cidr.js';
import { parseMasterKey } from './platform/settings/secret-box.js';

const MIN_SECRET_LENGTH = 32;

function isBareOrigin(v: string): boolean {
  try {
    const u = new URL(v);
    return (
      (u.protocol === 'http:' || u.protocol === 'https:') && u.origin === v && !v.includes('*')
    );
  } catch {
    return false;
  }
}

function isHttpsOrLoopback(v: string): boolean {
  const u = new URL(v);
  return u.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
}

const origin = z
  .string()
  .refine(
    isBareOrigin,
    'must be a bare http(s) origin (scheme://host[:port], no path, no wildcard)',
  );

/**
 * Ukraine Alarm key (ADR 0015): printable ASCII without whitespace, 16-128 characters (it goes into
 * the Authorization header as is). Never logged or returned.
 */
const TOKEN_SHAPE = /^[\x21-\x7e]{16,128}$/;
export const DEFAULT_ALERTS_API_BASE = 'https://api.ukrainealarm.com';
const ALERTS_API_HOST = 'api.ukrainealarm.com';
/** Polling interval of the alerts service: allowed range and default, seconds. */
export const ALERTS_POLL_INTERVAL_SEC = { min: 20, max: 300, default: 30 } as const;
/** Hard cap of requests per rolling minute to the provider (process-wide). */
export const ALERTS_MAX_REQ_PER_MIN = { min: 1, max: 6, default: 2 } as const;

/** Integer env value clamped to the range; `clamped` tells the caller to warn (the value is not echoed). */
function clampedInt(
  raw: string | undefined,
  r: { min: number; max: number; default: number },
): { value: number; clamped: boolean } {
  const t = raw?.trim();
  if (!t) return { value: r.default, clamped: false };
  const n = /^\d{1,9}$/.test(t) ? Number(t) : NaN;
  if (!Number.isFinite(n)) return { value: r.default, clamped: true };
  const value = Math.min(r.max, Math.max(r.min, n));
  return { value, clamped: value !== n };
}

/** Like boolEnv, but unset means true. */
const boolEnvOn = z
  .string()
  .default('')
  .transform((v) => v.trim().toLowerCase())
  .pipe(z.enum(['', 'true', 'false'], { message: 'must be "true" or "false"' }))
  .transform((v) => v !== 'false');

const boolEnv = z
  .string()
  .default('')
  .transform((v) => v.trim().toLowerCase())
  .pipe(z.enum(['', 'true', 'false'], { message: 'must be "true" or "false"' }))
  .transform((v) => v === 'true');

/** A master key of the platform settings: base64 of 32 bytes. The error never repeats the value. */
const masterKey = (name: string) =>
  z
    .string()
    .refine((v) => parseMasterKey(v) !== null, `${name} must be base64 of 32 bytes (value hidden)`)
    .optional();

/** An encryption secret: long enough, and not the `<...>` placeholder copied from the instruction. */
const strongSecret = (name: string) =>
  z
    .string()
    .min(MIN_SECRET_LENGTH, `${name} must be at least ${MIN_SECRET_LENGTH} characters`)
    .refine(
      (v) => !v.trimStart().startsWith('<'),
      `${name} is still the placeholder: put a random value there`,
    )
    .optional();

/**
 * Telegram bot token (BotFather): `<digits>:<35 URL-safe characters>`. A malformed one is refused
 * at start; the message never echoes the value. The token lives only in the environment.
 */
/** An absolute directory path, or empty (= not set). The value is never echoed in an error. */
const absolutePath = z
  .string()
  .trim()
  .max(500)
  .refine((v) => v === '' || isAbsolute(v), 'must be an absolute path');

const telegramToken = z
  .string()
  .trim()
  .regex(/^\d{5,15}:[A-Za-z0-9_-]{30,100}$/, 'is not a valid Telegram bot token (value hidden)');
/** A numeric chat id (groups are negative) or a public channel name. */
const telegramChatId = z
  .string()
  .trim()
  .regex(/^(-?\d{1,20}|@[A-Za-z][A-Za-z0-9_]{4,31})$/, 'must be a numeric chat id or @channel');

/** Comma-separated CIDR list; every entry is validated at start (compileCidrMatcher throws). */
const cidrList = z
  .string()
  .default('')
  .transform((v) =>
    v
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      // A bare address is one host.
      .map((s) => {
        const a = s.includes('/') ? null : parseAddress(s);
        return a ? `${s}/${a.v4 ? 32 : 128}` : s;
      }),
  )
  .pipe(z.array(z.string().max(60)).max(100))
  .superRefine((list, ctx) => {
    const mapped = list.find((c) => /^::ffff:/i.test(c));
    if (mapped !== undefined) {
      ctx.addIssue({
        code: 'custom',
        message: `IPv4-mapped IPv6 entry ${JSON.stringify(mapped)}: write the IPv4 form (a.b.c.d or a.b.c.d/N)`,
      });
      return;
    }
    try {
      compileCidrMatcher(list);
    } catch (err) {
      ctx.addIssue({ code: 'custom', message: (err as Error).message });
    }
  });

/** First path segments the server and nginx own; a base path may not be one of them or sit below one. */
export const RESERVED_PATH_SEGMENTS = [
  'api',
  'ws',
  'assets',
  'locales',
  'sw.js',
  'sw-kill.js',
  'index.html',
  'favicon.ico',
  'robots.txt',
  'manifest.webmanifest',
] as const;
const BASE_PATH_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._~-]*$/;

/**
 * A base path of one UI zone (ADR 0027): `/a` or `/a/b`, no trailing or double slash, no dot
 * segment, characters of a plain URL path only (nothing that needs escaping), not reserved.
 */
const basePath = (name: string) =>
  z
    .string()
    .trim()
    .max(64, `${name} is too long`)
    .superRefine((v, ctx) => {
      const fail = (message: string) => ctx.addIssue({ code: 'custom', message });
      if (!v.startsWith('/') || v === '/') return fail('must start with "/" and name a folder');
      if (v.endsWith('/')) return fail('must not end with "/"');
      const segments = v.slice(1).split('/');
      if (segments.some((s) => s === '')) return fail('must not contain "//"');
      if (segments.some((s) => s === '.' || s === '..'))
        return fail('must not contain "." or ".."');
      if (!segments.every((s) => BASE_PATH_SEGMENT.test(s))) {
        return fail('may contain only letters, digits and ". _ ~ -" between slashes');
      }
      if (
        (RESERVED_PATH_SEGMENTS as readonly string[]).includes((segments[0] ?? '').toLowerCase())
      ) {
        return fail(`is reserved (${RESERVED_PATH_SEGMENTS.map((r) => `/${r}`).join(', ')})`);
      }
    })
    .optional();

const nestedOrEqual = (a: string, b: string): boolean =>
  a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);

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
  // Address of the cabinet (admin UI) for the support ticket link made by the superadmin (ADR 0019).
  // Unset = a relative link (one origin through the dev proxy). Only ever read from here.
  CABINET_ORIGIN: origin.optional(),
  // One origin, two zones (ADR 0027): browser base paths of the superadmin UI and of the clinic cabinet.
  SUPERADMIN_BASE_PATH: basePath('SUPERADMIN_BASE_PATH'),
  CABINET_BASE_PATH: basePath('CABINET_BASE_PATH'),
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
  // Ukraine Alarm (ADR 0015): the key is a secret of the server; the base URL is fixed
  // configuration (a test points it at a local fake), never user input.
  UKRAINEALARM_TOKEN: z.string().optional(),
  UKRAINEALARM_API_BASE: origin.optional(),
  /** Production only: allows a base URL other than api.ukrainealarm.com (a mirror, a proxy). */
  UKRAINEALARM_API_BASE_ALLOW_CUSTOM: boolEnv,
  UKRAINEALARM_POLL_INTERVAL_SEC: z.string().optional(),
  UKRAINEALARM_MAX_REQ_PER_MIN: z.string().optional(),
  /** Whole-oblast promotion (ADR 0015); "false" switches it off. */
  UKRAINEALARM_PROMOTE_OBLAST: boolEnvOn,
  /** The variable of the replaced provider: only detected, to log one warning; never used. */
  ALERTS_TOKEN: z.string().optional(),
  // Queue integration (task 7.1, ADR 0014): secret that encrypts the clinics' queue API keys at
  // rest. Not the session secret in production: rotating one must not destroy the other.
  QUEUE_KEY_SECRET: strongSecret('QUEUE_KEY_SECRET'),
  // Previous value of QUEUE_KEY_SECRET during a rotation: keys saved under it still open and are
  // re-encrypted with the current secret on the next save of the queue settings.
  QUEUE_KEY_SECRET_PREVIOUS: strongSecret('QUEUE_KEY_SECRET_PREVIOUS'),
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
  // Superadmin (ADR 0017): the secret that encrypts the TOTP secrets of the platform users, and the
  // origins of the superadmin UI. In production the platform routes exist only with both.
  // Outgoing mail (ADR 0022): SMTP is on only with the host AND the sender; otherwise the console
  // transport is used (the link of a mail is printed in development, nothing is sent).
  SMTP_HOST: z.string().trim().min(1).max(253).optional(),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).optional(),
  SMTP_USER: z.string().max(256).optional(),
  SMTP_PASS: z.string().max(512).optional(),
  SMTP_FROM: z.string().trim().min(3).max(254).optional(),
  // ADR 0028: true = a user whose e-mail is not confirmed can only confirm it or sign out.
  REQUIRE_VERIFIED_EMAIL: boolEnv,
  // Monitoring notifications (ADR 0024): both variables or none; the token is a secret.
  TELEGRAM_BOT_TOKEN: telegramToken.optional(),
  TELEGRAM_CHAT_ID: telegramChatId.optional(),
  /** Minutes between two messages of the same event type (1-1440, default 60). */
  NOTIFY_DEDUP_MIN: z.coerce.number().int().min(1).max(1440).default(60),
  // Host monitoring (R1.8a): thresholds of the free-disk and last-backup alerts.
  MONITOR_DISK_MIN_PERCENT: z.coerce.number().min(1).max(90).default(15),
  MONITOR_DISK_MIN_GB: z.coerce.number().min(0).max(100_000).default(5),
  MONITOR_BACKUP_MAX_AGE_HOURS: z.coerce.number().min(1).max(720).default(26),
  /** Directory of backup.sh (holds the .last-success marker); empty = the backup check is "unknown". */
  BACKUP_DIR: absolutePath.optional(),
  /** Extra directory whose file system is checked for free space (the database/data disk). */
  MONITOR_DISK_PATH: absolutePath.optional(),
  // Superadmin IP allowlist (ADR 0024): CIDR list; empty = off.
  PLATFORM_IP_ALLOWLIST: cidrList,
  // Directory of the uploaded Android APKs, outside the web root (ADR 0025). Empty = default in dev/test, off in production.
  APK_STORAGE_DIR: z.string().trim().max(500).optional(),
  // Support contact of the platform (R1.2): shown to a CLOSED client on its boards and in the
  // cabinet. Public by nature, not a secret; both optional.
  PLATFORM_SUPPORT_EMAIL: z
    .string()
    .trim()
    .transform((v) => v || undefined)
    .pipe(z.email().max(254).optional())
    .optional(),
  PLATFORM_SUPPORT_PHONE: z
    .string()
    .trim()
    .transform((v) => v || undefined)
    .pipe(
      z
        .string()
        .regex(/^\+?[0-9][0-9 ()-]{4,28}[0-9]$/, 'must look like a phone number')
        .optional(),
    )
    .optional(),
  // Idle timeout of a superadmin session, in minutes (ADR 0038); the 8 hour absolute limit stays.
  PLATFORM_SESSION_IDLE_MIN: z.coerce.number().int().min(30).max(60).default(45),
  // Size of the database connection pool of this process (R1.4d).
  DB_POOL_MAX: z.coerce.number().int().min(2).max(50).default(10),
  PLATFORM_KEY_SECRET: strongSecret('PLATFORM_KEY_SECRET'),
  // ADR 0048: the master key of the platform settings (secrets at rest), base64 of 32 bytes. Not
  // PLATFORM_KEY_SECRET: rotating one must not destroy the other. The PREVIOUS value only opens
  // what a rotation (`platform:rotate-secrets`) has not yet re-sealed.
  PLATFORM_SECRETS_KEY: masterKey('PLATFORM_SECRETS_KEY'),
  PLATFORM_SECRETS_KEY_PREVIOUS: masterKey('PLATFORM_SECRETS_KEY_PREVIOUS'),
  PLATFORM_ORIGINS: z
    .string()
    .default('')
    .transform((v) =>
      v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    )
    .pipe(z.array(origin)),
});

/** Where the superadmin dev server listens (never used in production). */
const DEV_PLATFORM_ORIGINS = ['http://localhost:5175', 'http://localhost:5275'];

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
  /** Address of the cabinet for the support ticket link; unset = relative link (ADR 0019). */
  cabinetOrigin: string | undefined;
  /** Browser path of the superadmin UI (default /admin); its API is always /api/platform. */
  superadminBasePath: string;
  /** Browser path of the clinic cabinet (default /organization); its API is /api/*. */
  cabinetBasePath: string;
  /** True when the origin is behind Cloudflare and `CF-Connecting-IP` must be trusted. */
  cloudflareMode: boolean;
  /** CIDR override of the Cloudflare list; empty = the embedded default list. */
  cloudflareCidrs: string[];
  /** Ukraine Alarm key; undefined = not set or malformed (the alerts service reports `no_token`). */
  alertsToken: string | undefined;
  /** True when UKRAINEALARM_TOKEN was set but is not a usable header value (ignored, a warning is logged). */
  alertsTokenMalformed: boolean;
  /** Base URL of the alerts API (origin, https in production). */
  alertsApiBase: string;
  /** Polling interval, seconds (20-300, default 30). */
  alertsPollIntervalSec: number;
  /** Hard cap of provider requests per rolling minute (1-6, default 2). */
  alertsMaxReqPerMin: number;
  alertsPromoteOblast: boolean;
  /** An interval/cap value was out of range or not a number: clamped, the caller warns once. */
  alertsLimitsClamped: boolean;
  /** The old provider's token variable is still set: ignored, the caller warns once. */
  legacyAlertsTokenSet: boolean;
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
  /** False only in production without PLATFORM_KEY_SECRET or PLATFORM_ORIGINS. */
  platformEnabled: boolean;
  /** Encrypts TOTP secrets. Outside production it falls back to the session secret. */
  platformKeySecret: string | undefined;
  /** The key is the random per-process session secret: nothing encrypted with it survives. */
  platformKeyIsEphemeral: boolean;
  /**
   * Master key of the platform settings (ADR 0048). In production only from PLATFORM_SECRETS_KEY
   * (undefined = secrets cannot be saved); elsewhere a key derived from PLATFORM_KEY_SECRET, so a
   * developer needs no setup (a restart with a random session secret loses them, like any dev data).
   */
  platformSecretsKey: Buffer | undefined;
  /** True when the key above is the development one derived from PLATFORM_KEY_SECRET (never in production). */
  platformSecretsKeyDerived: boolean;
  /** The key before a rotation, for opening values not yet re-sealed. */
  platformSecretsKeyPrevious: Buffer | undefined;
  platformOrigins: string[];
  /** Outgoing mail; undefined = no SMTP (the console transport). */
  smtp: SmtpConfig | undefined;
  /** ADR 0028: the cabinet refuses a user without a confirmed e-mail (403 `email_not_verified`). */
  requireVerifiedEmail: boolean;
  /** Telegram notifications; undefined = off (one of the two variables missing, or both). */
  telegram: { botToken: string; chatId: string } | undefined;
  /** Exactly one of TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID is set: notifications stay off, warn once. */
  telegramIncomplete: boolean;
  notifyDedupMs: number;
  /** Thresholds and directories of the host checks (R1.8a). Paths never leave the server. */
  hostMonitor: {
    minFreePercent: number;
    minFreeGb: number;
    backupMaxAgeHours: number;
    backupDir: string | undefined;
    diskPath: string | undefined;
  };
  /** CIDR ranges allowed to reach /api/platform/*; empty = the check is off. */
  platformIpAllowlist: string[];
  /** Idle timeout of a superadmin session (30-60 minutes, default 45), in ms. */
  platformSessionIdleMs: number;
  /** Size of the database connection pool (2-50, default 10). */
  dbPoolMax: number;
  /** Where uploaded APKs are kept; undefined = the APK upload and update routes are off. */
  apkStorageDir: string | undefined;
  /** Support contact shown to a closed client (R1.2); undefined = "the platform administrator". */
  supportEmail: string | undefined;
  supportPhone: string | undefined;
}

export interface SmtpConfig {
  host: string;
  port: number;
  user: string | undefined;
  pass: string | undefined;
  from: string;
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
  if (isProduction && e.CABINET_ORIGIN && !e.CABINET_ORIGIN.startsWith('https://')) {
    throw new Error(
      'Invalid environment configuration:\nCABINET_ORIGIN: must be https in production',
    );
  }
  // One origin is allowed for both parts (ADR 0027): the isolation is by cookie names and paths,
  // not by host. The superadmin may share the origin of PUBLIC_URL / CABINET_ORIGIN, but never one of
  // the extra CORS origins (those belong to other front ends).
  if (isProduction && e.PLATFORM_ORIGINS.some((o) => e.CORS_ORIGINS.includes(o))) {
    throw new Error(
      'Invalid environment configuration:\nPLATFORM_ORIGINS: must not contain an entry of CORS_ORIGINS (it may equal PUBLIC_URL)',
    );
  }
  if (isProduction && e.PUBLIC_URL && e.CABINET_ORIGIN && e.PUBLIC_URL !== e.CABINET_ORIGIN) {
    throw new Error(
      'Invalid environment configuration:\nCABINET_ORIGIN: must be the same origin as PUBLIC_URL (one origin, ADR 0027)',
    );
  }
  // Forgotten NODE_ENV: the default is development, where cookies are not Secure and carry no
  // __Secure- prefix. A real https address there means a misconfigured deployment.
  if (e.NODE_ENV === 'development' && e.PUBLIC_URL?.startsWith('https://')) {
    throw new Error(
      'Invalid environment configuration:\nNODE_ENV: PUBLIC_URL is https but NODE_ENV is not "production" (cookies would not be Secure); set NODE_ENV=production',
    );
  }
  // Links of mails carry one-time tokens: https, except a server probed on its own machine.
  if (isProduction && e.PUBLIC_URL && !isHttpsOrLoopback(e.PUBLIC_URL)) {
    throw new Error('Invalid environment configuration:\nPUBLIC_URL: must be https in production');
  }
  if (e.SMTP_HOST && Boolean(e.SMTP_USER) !== Boolean(e.SMTP_PASS)) {
    const missingVar = e.SMTP_USER ? 'SMTP_PASS' : 'SMTP_USER';
    throw new Error(
      `Invalid environment configuration:\n${missingVar}: SMTP_USER and SMTP_PASS go together`,
    );
  }
  const superadminBasePath = e.SUPERADMIN_BASE_PATH ?? '/admin';
  const cabinetBasePath = e.CABINET_BASE_PATH ?? '/organization';
  if (nestedOrEqual(superadminBasePath, cabinetBasePath)) {
    throw new Error(
      'Invalid environment configuration:\nSUPERADMIN_BASE_PATH / CABINET_BASE_PATH: must differ and must not be nested into each other',
    );
  }
  const rawToken = e.UKRAINEALARM_TOKEN?.trim();
  const interval = clampedInt(e.UKRAINEALARM_POLL_INTERVAL_SEC, ALERTS_POLL_INTERVAL_SEC);
  const maxReq = clampedInt(e.UKRAINEALARM_MAX_REQ_PER_MIN, ALERTS_MAX_REQ_PER_MIN);
  const alertsApiBase = e.UKRAINEALARM_API_BASE ?? DEFAULT_ALERTS_API_BASE;
  if (isProduction && !alertsApiBase.startsWith('https://')) {
    throw new Error(
      'Invalid environment configuration:\nUKRAINEALARM_API_BASE: must be https in production',
    );
  }
  // The token goes to this host: in production only the real API unless the operator opts in.
  if (
    isProduction &&
    !e.UKRAINEALARM_API_BASE_ALLOW_CUSTOM &&
    new URL(alertsApiBase).host !== ALERTS_API_HOST
  ) {
    throw new Error(
      `Invalid environment configuration:\nUKRAINEALARM_API_BASE: must be ${ALERTS_API_HOST} in production (set UKRAINEALARM_API_BASE_ALLOW_CUSTOM=true to override)`,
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
    cabinetOrigin: e.CABINET_ORIGIN,
    superadminBasePath,
    cabinetBasePath,
    cloudflareMode: e.CLOUDFLARE_MODE ?? false,
    cloudflareCidrs: e.CLOUDFLARE_CIDRS,
    alertsToken: rawToken && TOKEN_SHAPE.test(rawToken) ? rawToken : undefined,
    alertsTokenMalformed: Boolean(rawToken) && !TOKEN_SHAPE.test(rawToken ?? ''),
    alertsApiBase,
    alertsPollIntervalSec: interval.value,
    alertsMaxReqPerMin: maxReq.value,
    alertsPromoteOblast: e.UKRAINEALARM_PROMOTE_OBLAST,
    alertsLimitsClamped: interval.clamped || maxReq.clamped,
    legacyAlertsTokenSet: Boolean(e.ALERTS_TOKEN?.trim()) && !rawToken,
    queueKeySecret: e.QUEUE_KEY_SECRET ?? (e.QUEUE_ALLOW_LOCAL ? sessionSecret : undefined),
    queueKeySecretPrevious: e.QUEUE_KEY_SECRET_PREVIOUS,
    queueAllowLocal: e.QUEUE_ALLOW_LOCAL,
    queueAllowedPorts: e.QUEUE_ALLOW_LOCAL
      ? null
      : e.QUEUE_ALLOWED_PORTS.length > 0
        ? e.QUEUE_ALLOWED_PORTS.map(Number)
        : [443],
    queueMockKey: e.QUEUE_MOCK_KEY,
    platformEnabled:
      !isProduction || Boolean(e.PLATFORM_KEY_SECRET && e.PLATFORM_ORIGINS.length > 0),
    platformKeySecret: e.PLATFORM_KEY_SECRET ?? (isProduction ? undefined : sessionSecret),
    platformKeyIsEphemeral: !e.PLATFORM_KEY_SECRET && !isProduction && !e.SESSION_SECRET,
    platformSecretsKey: e.PLATFORM_SECRETS_KEY
      ? (parseMasterKey(e.PLATFORM_SECRETS_KEY) ?? undefined)
      : isProduction
        ? undefined
        : createHash('sha256')
            .update('medtablo-dev-secrets-key')
            .update(e.PLATFORM_KEY_SECRET ?? sessionSecret)
            .digest(),
    platformSecretsKeyDerived: !e.PLATFORM_SECRETS_KEY && !isProduction,
    platformSecretsKeyPrevious: e.PLATFORM_SECRETS_KEY_PREVIOUS
      ? (parseMasterKey(e.PLATFORM_SECRETS_KEY_PREVIOUS) ?? undefined)
      : undefined,
    platformOrigins:
      e.PLATFORM_ORIGINS.length > 0 || isProduction ? e.PLATFORM_ORIGINS : DEV_PLATFORM_ORIGINS,
    smtp:
      e.SMTP_HOST && e.SMTP_FROM
        ? {
            host: e.SMTP_HOST,
            port: e.SMTP_PORT ?? 587,
            user: e.SMTP_USER,
            pass: e.SMTP_PASS,
            from: e.SMTP_FROM,
          }
        : undefined,
    telegram:
      e.TELEGRAM_BOT_TOKEN && e.TELEGRAM_CHAT_ID
        ? { botToken: e.TELEGRAM_BOT_TOKEN, chatId: e.TELEGRAM_CHAT_ID }
        : undefined,
    telegramIncomplete: Boolean(e.TELEGRAM_BOT_TOKEN) !== Boolean(e.TELEGRAM_CHAT_ID),
    notifyDedupMs: e.NOTIFY_DEDUP_MIN * 60_000,
    hostMonitor: {
      minFreePercent: e.MONITOR_DISK_MIN_PERCENT,
      minFreeGb: e.MONITOR_DISK_MIN_GB,
      backupMaxAgeHours: e.MONITOR_BACKUP_MAX_AGE_HOURS,
      backupDir: e.BACKUP_DIR || undefined,
      diskPath: e.MONITOR_DISK_PATH || undefined,
    },
    platformIpAllowlist: e.PLATFORM_IP_ALLOWLIST,
    platformSessionIdleMs: e.PLATFORM_SESSION_IDLE_MIN * 60_000,
    dbPoolMax: e.DB_POOL_MAX,
    requireVerifiedEmail: e.REQUIRE_VERIFIED_EMAIL,
    supportEmail: e.PLATFORM_SUPPORT_EMAIL,
    supportPhone: e.PLATFORM_SUPPORT_PHONE,
    apkStorageDir: e.APK_STORAGE_DIR || (isProduction ? undefined : join(tmpdir(), 'medtablo-apk')),
  };
}

/** The pool size alone, for code that opens the database before (or without) the whole configuration. */
export function dbPoolMaxFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const parsed = z.coerce
    .number()
    .int()
    .min(2)
    .max(50)
    .default(10)
    .safeParse(env.DB_POOL_MAX === '' ? undefined : env.DB_POOL_MAX);
  if (!parsed.success)
    throw new Error('Invalid environment configuration:\nDB_POOL_MAX: must be an integer 2-50');
  return parsed.data;
}
