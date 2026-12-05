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
    sessionSecret: e.SESSION_SECRET ?? randomBytes(32).toString('hex'),
    sessionSecretIsEphemeral: !e.SESSION_SECRET,
    corsOrigins: e.CORS_ORIGINS,
    publicUrl: e.PUBLIC_URL,
    cloudflareMode: e.CLOUDFLARE_MODE ?? false,
    cloudflareCidrs: e.CLOUDFLARE_CIDRS,
  };
}
