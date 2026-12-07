import type { FastifyRequest } from 'fastify';
import { AppError } from './http-errors.js';

export interface ImportRateLimit {
  max: number;
  windowMs: number;
}

/** Fixed-window counter per user id (the guard runs after authentication, unlike an IP hook). */
export function createLimiter({ max, windowMs }: ImportRateLimit) {
  const hits = new Map<string, { count: number; resetAt: number }>();
  return (req: FastifyRequest) => {
    const now = Date.now();
    for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
    const key = req.auth!.user.id;
    const cur = hits.get(key) ?? { count: 0, resetAt: now + windowMs };
    cur.count++;
    hits.set(key, cur);
    if (cur.count > max) {
      throw new AppError(429, 'too_many_requests', 'Забагато запитів, спробуйте пізніше');
    }
  };
}
