// CSRF check of the platform routes (ADR 0017): every unsafe request needs an Origin from
// PLATFORM_ORIGINS, with or without a cookie. The client check (auth/csrf.ts) steps aside for these
// routes, and the client origins are not accepted here.
import type { FastifyReply, FastifyRequest } from 'fastify';
import { errorBody } from '../http-errors.js';
import { pathnameOf } from '../request-path.js';

export const PLATFORM_PREFIX = '/api/platform';
const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

/** By the MATCHED route pattern, never the raw URL (`/api/%70latform/...` routes here too). */
export const isPlatformRoute = (url: string | undefined): boolean =>
  url === PLATFORM_PREFIX || Boolean(url?.startsWith(`${PLATFORM_PREFIX}/`));

/** Also by the decoded path: preflights and unknown addresses match no platform route pattern. */
export const isPlatformRequest = (req: FastifyRequest): boolean =>
  isPlatformRoute(req.routeOptions.url) || isPlatformRoute(pathnameOf(req.url));

export function platformOriginGuard(allowed: ReadonlySet<string>) {
  return async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    if (!isPlatformRoute(req.routeOptions.url) || SAFE.has(req.method)) return;
    const origin = req.headers.origin;
    if (origin === undefined || !allowed.has(origin)) {
      return reply
        .status(403)
        .send(errorBody('csrf_origin', 'Запит відхилено: недозволене джерело (Origin)'));
    }
  };
}
