// IP allowlist of the superadmin (СА-7, ADR 0024): with PLATFORM_IP_ALLOWLIST set, only these
// networks may reach /api/platform/*. The address is the one the app attributes a request to
// (`clientIp`, client-ip.ts): CF-Connecting-IP only when the socket peer is a Cloudflare range and
// CLOUDFLARE_MODE is on, otherwise the trusted hop. This file adds no IP resolution of its own.
//
// A refusal is 403 with a fixed body (the list is never revealed). It is journaled, but a hostile
// scanner must not fill the journal: one row per network and 10 minutes, and at most 30 rows per
// 10 minutes for the whole process. The log line follows the same throttle.
import type { FastifyBaseLogger, FastifyRequest } from 'fastify';
import { bucketKey, compileCidrMatcher } from '../cidr.js';
import type { PrismaClient } from '../db.js';
import { AppError } from '../http-errors.js';
import { pathnameOf } from '../request-path.js';
import { isPlatformRequest } from './csrf.js';

export const IP_DENIED_ACTION = 'platform.ip_denied';
export const IP_DENIED_ACTOR = 'ip-allowlist';
const WINDOW_MS = 10 * 60_000;
const MAX_ROWS_PER_WINDOW = 30;
const MAX_TRACKED = 1000;
const MAX_PATH = 120;

/** Entries so wide that the allowlist protects little: IPv4 shorter than /16, IPv6 shorter than /32. */
export function broadEntries(cidrs: readonly string[]): string[] {
  return cidrs.filter((c) => {
    const i = c.lastIndexOf('/');
    const prefix = Number(c.slice(i + 1));
    return c.includes(':') ? prefix < 32 : prefix < 16;
  });
}

export interface AllowlistDeps {
  cidrs: readonly string[];
  clientIp: (req: FastifyRequest) => string;
  db: Pick<PrismaClient, 'auditLog'>;
  log: Pick<FastifyBaseLogger, 'warn'>;
  clock: () => number;
}

/** `onRequest` hook body. Not registered when the list is empty. */
export function createPlatformIpGuard(deps: AllowlistDeps) {
  const allowed = compileCidrMatcher(deps.cidrs);
  const seen = new Map<string, number>();
  let windowStart = 0;
  let rows = 0;

  /** True when this refusal should be written (and logged) now. */
  const shouldRecord = (key: string, now: number): boolean => {
    if (now - windowStart >= WINDOW_MS) {
      windowStart = now;
      rows = 0;
    }
    const last = seen.get(key);
    if ((last !== undefined && now - last < WINDOW_MS) || rows >= MAX_ROWS_PER_WINDOW) return false;
    if (seen.size >= MAX_TRACKED) {
      for (const [k, at] of seen) if (now - at >= WINDOW_MS) seen.delete(k);
      // Still full of fresh entries: forget the oldest one (insertion order).
      if (seen.size >= MAX_TRACKED) seen.delete(seen.keys().next().value as string);
    }
    seen.set(key, now);
    rows += 1;
    return true;
  };

  return async (req: FastifyRequest): Promise<void> => {
    if (!isPlatformRequest(req)) return;
    const ip = deps.clientIp(req);
    if (allowed(ip)) return;
    const now = deps.clock();
    if (shouldRecord(bucketKey(ip), now)) {
      // Pattern when matched, else the decoded path; never the query string or a body.
      // Anything outside printable ASCII (control, bidi, unicode tricks) becomes '?'.
      const path = (req.routeOptions.url ?? pathnameOf(req.url))
        .slice(0, MAX_PATH)
        .replace(/[^\x20-\x7e]/g, '?');
      deps.log.warn({ ip, method: req.method }, 'platform ip allowlist: request refused');
      try {
        await deps.db.auditLog.create({
          data: {
            actorType: 'system',
            actor: IP_DENIED_ACTOR,
            action: IP_DENIED_ACTION,
            entity: 'platform',
            ip,
            details: { method: req.method, path },
          },
        });
      } catch (err) {
        deps.log.warn({ err: (err as Error).name }, 'platform ip allowlist: journal write failed');
      }
    }
    throw new AppError(403, 'ip_not_allowed', 'Доступ з цієї адреси заборонено');
  };
}
