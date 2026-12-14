import type { FastifyReply, FastifyRequest } from 'fastify';
import { errorBody } from '../http-errors.js';
import { isPlatformRoute } from '../platform/csrf.js';

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Routes (exact `routeOptions.url` patterns) that skip the Origin check. Empty on purpose: add an
 * entry only for a route that is never reachable with a browser session (e.g. player-token
 * endpoints) and say why next to it. Never match by path prefix: Fastify normalises encoded
 * segments (`/%61pi/...`), so a raw-URL prefix test can be bypassed.
 */
export const CSRF_EXEMPT_ROUTES: ReadonlySet<string> = new Set();

/**
 * CSRF defence (docs/SECURITY.md): SameSite=Strict cookie plus an Origin check on every unsafe
 * request (any path: no prefix filter).
 * - Origin present: must be exactly one of CORS_ORIGINS / PUBLIC_URL, otherwise 403.
 * - Origin absent: allowed only when the request carries no session cookie (non-browser clients
 *   such as curl or screens authenticating with their own token). A browser always sends Origin
 *   on cross-site POST/PUT/PATCH/DELETE, so a cookie request without it is rejected.
 * No token round-trip is needed, so the SPA needs no extra code. GET handlers must stay free of
 * side effects.
 */
export function csrfOriginGuard(
  allowed: Set<string>,
  cookieName: string,
  exempt: ReadonlySet<string> = CSRF_EXEMPT_ROUTES,
) {
  return async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    if (SAFE.has(req.method)) return;
    if (exempt.has(req.routeOptions.url ?? '')) return;
    // The superadmin routes have their own, stricter check with their own origins
    // (platform/csrf.ts). They exist only when that check is registered with them.
    if (isPlatformRoute(req.routeOptions.url)) return;
    const origin = req.headers.origin;
    const hasSession = (req.headers.cookie ?? '')
      .split(/;\s*/)
      .some((c) => c.startsWith(`${cookieName}=`));
    const ok = origin === undefined ? !hasSession : allowed.has(origin);
    if (!ok) {
      return reply
        .status(403)
        .send(errorBody('csrf_origin', 'Запит відхилено: недозволене джерело (Origin)'));
    }
  };
}
