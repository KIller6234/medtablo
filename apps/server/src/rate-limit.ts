import rateLimit from '@fastify/rate-limit';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { sessionCookieName } from './auth/cookies.js';
import { hashToken } from './auth/service.js';
import { ipBucketKey, type ClientIpResolver } from './client-ip.js';
import { AppError } from './http-errors.js';
import { pathnameOf } from './request-path.js';

export interface ApiRateLimit {
  /** Reads (GET/HEAD/OPTIONS) per window and key. Default 300. */
  read: number;
  /** Writes (every other method) per window and key. Default 60. */
  write: number;
  windowMs: number;
}
export const DEFAULT_API_RATE_LIMIT: ApiRateLimit = { read: 300, write: 60, windowMs: 60_000 };

/**
 * Routes with their own limiter or none: auth (own limits), player (token limiters, many screens
 * share one hospital address), health (probes), and everything that is not the API. Decided by the
 * MATCHED route (`routeOptions.url`), never by the raw request line: an absolute-form target
 * (`GET http://x/api/doctors`) is routed to the admin route but would not start with `/api/`.
 * An unmatched request (404) falls back to the parsed pathname and is limited unless it is outside
 * `/api/`, so 404s under `/api/auth/*` cost the caller a token of the global bucket too.
 */
/** The superadmin API has its own limiter (platform/index.ts); it never spends the cabinet bucket. */
const isPlatformPath = (p: string): boolean =>
  p === '/api/platform' || p.startsWith('/api/platform/');

export function isExcluded(req: Pick<FastifyRequest, 'url' | 'routeOptions'>): boolean {
  const matched = req.routeOptions?.url;
  if (matched !== undefined) {
    return (
      !matched.startsWith('/api/') ||
      matched === '/api/health' ||
      matched.startsWith('/api/auth/') ||
      isPlatformPath(matched) ||
      matched.startsWith('/api/player/') ||
      // The public data of the website widget has its own limits (widget/routes.ts).
      matched.startsWith('/api/widget/') ||
      // The public API has its own limits, per address and per key (public-api/routes.ts).
      matched.startsWith('/api/public/v1/')
    );
  }
  const path = pathnameOf(req.url);
  return !path.startsWith('/api/') || path === '/api/health' || isPlatformPath(path);
}

const isRead = (method: string) => method === 'GET' || method === 'HEAD' || method === 'OPTIONS';

/** Constant key of excluded routes: @fastify/rate-limit calls `keyGenerator` before `allowList`, so
 *  nothing (above all no database lookup) may happen for them here. */
const EXCLUDED_KEY = 'excluded';

/**
 * Bounded cache with a TTL per entry and FIFO eviction (the oldest insertion goes first), so the
 * memory stays bounded and a flood of random values can never wipe the recent, useful entries.
 */
export class BoundedTtlCache<V> {
  private readonly map = new Map<string, { value: V; until: number }>();
  constructor(
    private readonly cap: number,
    private readonly now: () => number = Date.now,
  ) {}
  get(key: string): { value: V } | undefined {
    const hit = this.map.get(key);
    if (!hit) return undefined;
    if (hit.until <= this.now()) {
      this.map.delete(key);
      return undefined;
    }
    return { value: hit.value };
  }
  set(key: string, value: V, ttlMs: number): void {
    this.map.delete(key); // a refreshed key counts as the newest
    while (this.map.size >= this.cap) {
      const oldest = this.map.keys().next();
      if (oldest.done) break;
      this.map.delete(oldest.value);
    }
    this.map.set(key, { value, until: this.now() + ttlMs });
  }
  get size(): number {
    return this.map.size;
  }
}

export const SESSION_HIT_TTL_MS = 60_000;
/** A cookie that maps to no session costs one lookup per value per this window. */
export const SESSION_MISS_TTL_MS = 15_000;
export const SESSION_CACHE_CAP = 5000;

/**
 * One global limit for the authenticated admin API (security: ADR 0011 relied on it). The key is the
 * session user (a hospital NAT with many staff must not share a bucket), resolved read-only from the
 * cookie and cached for a minute; a missing, forged or expired cookie falls back to the IP bucket,
 * so rotating fake cookies never yields a fresh bucket. Reads and writes are counted apart.
 * Register BEFORE the routes it should cover.
 */
export async function registerApiRateLimit(
  app: FastifyInstance,
  deps: { clientIp: ClientIpResolver; limit?: Partial<ApiRateLimit> },
): Promise<void> {
  const limit = { ...DEFAULT_API_RATE_LIMIT, ...deps.limit };
  // hash -> user id, or null for "no such session" (negative entry, short TTL)
  const cache = new BoundedTtlCache<string | null>(SESSION_CACHE_CAP);

  async function userKey(req: FastifyRequest): Promise<string | undefined> {
    const token = req.cookies?.[sessionCookieName(req.server.authConfig)];
    if (!token || token.length > 256) return undefined;
    const id = hashToken(token);
    const hit = cache.get(id);
    if (hit) return hit.value ?? undefined;
    const userId = (await req.server.authService.peekUserId(token)) ?? null;
    cache.set(id, userId, userId ? SESSION_HIT_TTL_MS : SESSION_MISS_TTL_MS);
    return userId ?? undefined;
  }

  // Not `global: true`: the plugin appends its per-route hook AFTER a route's own `guard()` hook,
  // so a flood of 401s would escape the limit. An app-level `onRequest` hook runs before every
  // route-level hook (the cookie plugin, registered earlier, has parsed the cookies).
  await app.register(rateLimit, { global: false });
  const limiter = app.rateLimit({
    timeWindow: limit.windowMs,
    max: (req) => (isRead(req.method) ? limit.read : limit.write),
    allowList: (req) => isExcluded(req),
    keyGenerator: async (req) => {
      if (isExcluded(req)) return EXCLUDED_KEY;
      const user = await userKey(req);
      const who = user ? `u:${user}` : `ip:${ipBucketKey(deps.clientIp(req))}`;
      return `${who}:${isRead(req.method) ? 'r' : 'w'}`;
    },
    errorResponseBuilder: () =>
      new AppError(429, 'too_many_requests', 'Забагато запитів, спробуйте пізніше'),
  });
  app.addHook('onRequest', limiter);
}
