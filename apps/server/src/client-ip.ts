import type { FastifyRequest } from 'fastify';
import { bucketKey, canonicalAddress, compileCidrMatcher, type CidrMatcher } from './cidr.js';
import { CLOUDFLARE_CIDRS } from './cloudflare-ranges.js';

/** Per-IP bucket key: IPv4 as is, IPv6 by its /64 network (one customer holds a whole /64). */
export const ipBucketKey = bucketKey;

export type ClientIpResolver = (req: FastifyRequest) => string;

/** Options of `createClientIpResolver`. */
export interface ResolverOptions {
  /** True behind Cloudflare; dev / FastPanel without Cloudflare keep it false. */
  enabled: boolean;
  /** CIDR override of the Cloudflare list; empty/unset = the embedded default. */
  cidrs?: string[];
  /** Test seam for the matcher. */
  match?: CidrMatcher;
  /** Test seam for the header name. Defaults to `cf-connecting-ip`. */
  header?: string;
}

/** True when `address` is inside the (embedded or overridden) Cloudflare ranges. */
export function createCloudflareMatcher(cidrs?: string[]): CidrMatcher {
  return compileCidrMatcher(cidrs?.length ? cidrs : CLOUDFLARE_CIDRS);
}

/**
 * `onRequest` hook body: one warn line when traffic from a Cloudflare range shows that
 * CLOUDFLARE_MODE was forgotten. `req.ip` is undefined for a request whose socket our upgrade
 * layer already destroyed (the matcher would throw, once per hostile upgrade).
 */
export function createCloudflareHint(isCloudflare: CidrMatcher) {
  let warned = false;
  return async (req: FastifyRequest): Promise<void> => {
    if (warned || typeof req.ip !== 'string' || !isCloudflare(req.ip)) return;
    warned = true;
    req.log.warn(
      'request from a Cloudflare address while CLOUDFLARE_MODE is off: set CLOUDFLARE_MODE=true',
    );
  };
}

/**
 * The one place that decides which IP a request is attributed to (rate-limit buckets,
 * "same network" hint, audit journal, request logs).
 *
 * - Baseline is `req.ip`. Fastify resolves it with `trustProxy` (`'loopback'` in production,
 *   so the same-host Nginx is the only trusted hop). When traffic reaches Nginx through
 *   Cloudflare, that resolved address is the Cloudflare edge address.
 * - With `enabled` (CLOUDFLARE_MODE=true) and only when that trusted hop falls inside the
 *   Cloudflare CIDR list, the `CF-Connecting-IP` header (set only by Cloudflare) is
 *   authoritative and is returned instead, so limits and the journal see the real client.
 * - A header from any non-Cloudflare peer is ignored: the hop is not in the list, so the
 *   resolver falls back to `req.ip` (forged-header protection). A missing or malformed
 *   header falls back the same way. Failure always closes toward the trusted hop, never
 *   toward an attacker-chosen value.
 */
export function createClientIpResolver(opts: ResolverOptions): ClientIpResolver {
  const cidrs = opts.cidrs?.length ? opts.cidrs : CLOUDFLARE_CIDRS;
  const match = opts.match ?? compileCidrMatcher(cidrs);
  const header = opts.header ?? 'cf-connecting-ip';
  const enabled = opts.enabled;

  return (req: FastifyRequest): string => {
    // A request whose socket was destroyed before routing (a refused upgrade) has no `ip`; the
    // log serializer still asks. Never throw there.
    if (typeof req.ip !== 'string') return 'unknown';
    // Canonical text (IPv6 case/compression, IPv4-mapped -> IPv4): one client, one value.
    const trustedHop = canonicalAddress(req.ip) ?? req.ip;
    if (!enabled || !match(trustedHop)) return trustedHop;
    const raw = req.headers[header];
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (typeof value === 'string') {
      const canonical = canonicalAddress(value);
      if (canonical !== null) return canonical;
    }
    return trustedHop;
  };
}
