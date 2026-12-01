import type { FastifyRequest } from 'fastify';

/**
 * The one place that decides which IP a request is attributed to (rate-limit buckets, "same
 * network" hint). Until task 3.4a it is `req.ip`: behind Cloudflare in production that is an edge
 * address shared by strangers, so per-IP buckets are coarse and the global caps do the protecting.
 * 3.4a replaces only this body (trust `CF-Connecting-IP` from Cloudflare ranges only).
 */
export function clientIp(req: FastifyRequest): string {
  return req.ip;
}
