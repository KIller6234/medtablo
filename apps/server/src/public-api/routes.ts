// Public read-only API (ADR 0043): `Authorization: Bearer <key>`, no cookie, no session, GET only.
// Every refused key (missing, malformed, unknown, revoked, rotated) answers the same 401 (no oracle);
// a per-address limit counts BEFORE the key is checked, and failures have their own, smaller one.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { AppError } from '../http-errors.js';
import { WindowLimiter, type Verdict } from '../screens/window-limiter.js';
import type { PublicApi } from './service.js';

const MINUTE = 60_000;
/** Requests per minute: any request of an address, failed checks of an address, one key. */
export const PUBLIC_API_RATE = { address: 120, failures: 20, key: 60 } as const;

export interface PublicApiRoutesDeps {
  service: PublicApi;
  clock: () => number;
  /** Bucket of the client address. */
  clientIp: (req: FastifyRequest) => string;
  rate?: { address?: number; failures?: number; key?: number };
}

const BEARER_RE = /^Bearer ([^\s]{1,200})$/i;

const unauthorized = () =>
  new AppError(401, 'unauthorized', 'Потрібен дійсний API-ключ у заголовку Authorization: Bearer');

export function registerPublicApi(app: FastifyInstance, deps: PublicApiRoutesDeps): void {
  const { service, clock } = deps;
  const rate = {
    address: deps.rate?.address ?? PUBLIC_API_RATE.address,
    failures: deps.rate?.failures ?? PUBLIC_API_RATE.failures,
    key: deps.rate?.key ?? PUBLIC_API_RATE.key,
  };
  const byAddress = new WindowLimiter(rate.address, MINUTE, clock);
  const failures = new WindowLimiter(rate.failures, MINUTE, clock);
  const byKey = new WindowLimiter(rate.key, MINUTE, clock);

  function enforce(reply: FastifyReply, verdict: Verdict): void {
    if (verdict.ok) return;
    reply.header('retry-after', String(verdict.retryAfterSec));
    throw new AppError(429, 'too_many_requests', 'Забагато запитів, спробуйте пізніше');
  }

  app.get('/api/public/v1/schedule', { exposeHeadRoute: false }, async (req, reply) => {
    // First, so that every answer (401, 403, 429 too) is never stored and varies by the key.
    reply.header('cache-control', 'no-store').header('vary', 'Authorization');
    const ip = deps.clientIp(req);
    enforce(reply, failures.peek(ip));
    enforce(reply, byAddress.hit(ip));
    reply.header('www-authenticate', 'Bearer');
    const header = req.headers.authorization;
    const key = typeof header === 'string' ? BEARER_RE.exec(header)?.[1] : undefined;
    if (key === undefined) throw unauthorized();
    const row = await service.lookup(key);
    if (!row) {
      failures.record(ip);
      throw unauthorized();
    }
    reply.removeHeader('www-authenticate');
    enforce(reply, byKey.hit(row.id));
    const allowed = await service.access(row);
    if (!allowed) {
      throw new AppError(403, 'access_denied', 'Доступ закладу до розкладу через API недоступний');
    }
    const body = await service.schedule(row, allowed);
    await service.touch(row).catch((err: unknown) => {
      req.log.warn({ err: (err as Error).name }, 'public api: lastUsedAt not written');
    });
    return body;
  });
}
