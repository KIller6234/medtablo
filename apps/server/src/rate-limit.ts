import rateLimit from '@fastify/rate-limit';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { SESSION_COOKIE } from './auth/cookies.js';
import { hashToken } from './auth/service.js';
import { ipBucketKey, type ClientIpResolver } from './client-ip.js';
import { AppError } from './http-errors.js';

export interface ApiRateLimit {
  /** Reads (GET/HEAD/OPTIONS) per window and key. Default 300. */
  read: number;
  /** Writes (every other method) per window and key. Default 60. */
  write: number;
  windowMs: number;
}
export const DEFAULT_API_RATE_LIMIT: ApiRateLimit = { read: 300, write: 60, windowMs: 60_000 };

/** Routes with their own limiter or none: auth (own limits), player (token limiters, many screens
 *  share one hospital address), health (probes), and everything that is not the API. */
// Relies on Fastify's case-sensitive routing: `/API/x`, `//api/x` and the like are plain 404s, never routed
// to a handler, so they cannot be used to dodge the limit.
const isExcluded = (url: string): boolean =>
  !url.startsWith('/api/') ||
  url === '/api/health' ||
  url.startsWith('/api/health?') ||
  url.startsWith('/api/auth/') ||
  url.startsWith('/api/player/');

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
    const token = req.cookies?.[SESSION_COOKIE];
    if (!token || token.length > 256) return undefined;
    const id = hashToken(token);
    const hit = cache.get(id);
    if (hit) return hit.value ?? undefined;
    const userId = (await req.server.authService.peekUserId(token)) ?? null;
    cache.set(id, userId, userId ? SESSION_HIT_TTL_MS : SESSION_MISS_TTL_MS);
    return userId ?? undefined;
  }

  await app.register(rateLimit, {
    global: true,
    // Before the route's own guards (a flood of 401s is limited too); the cookie plugin, registered earlier, has parsed the cookies.
    hook: 'onRequest',
    timeWindow: limit.windowMs,
    max: (req) => (isRead(req.method) ? limit.read : limit.write),
    allowList: (req) => isExcluded(req.url),
    keyGenerator: async (req) => {
      if (isExcluded(req.url)) return EXCLUDED_KEY;
      const user = await userKey(req);
      const who = user ? `u:${user}` : `ip:${ipBucketKey(deps.clientIp(req))}`;
      return `${who}:${isRead(req.method) ? 'r' : 'w'}`;
    },
    errorResponseBuilder: () =>
      new AppError(429, 'too_many_requests', 'Забагато запитів, спробуйте пізніше'),
  });
}
