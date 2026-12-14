// Security headers per zone (ADR 0027). The static pages are served by nginx, which uses the same
// policies (deploy/nginx-site.conf, task R1.4c); the server applies them to its own answers under the
// base paths and to /api/platform, so a dev server or a missing nginx rule never leaves a gap.
import type { FastifyInstance } from 'fastify';
import type { Config } from './config.js';
import { pathnameOf } from './request-path.js';

export type Zone = 'superadmin' | 'cabinet' | 'other';

const PLATFORM_API = '/api/platform';
export const NOINDEX = 'noindex, nofollow, noarchive';

const under = (path: string, base: string): boolean => path === base || path.startsWith(`${base}/`);

export function zoneOf(
  pathname: string,
  config: Pick<Config, 'superadminBasePath' | 'cabinetBasePath'>,
): Zone {
  if (under(pathname, config.superadminBasePath) || under(pathname, PLATFORM_API)) {
    return 'superadmin';
  }
  if (under(pathname, config.cabinetBasePath)) return 'cabinet';
  return 'other';
}

/**
 * Two separate lists on purpose (identical today): a later loosening of the cabinet (СФ-8 may allow
 * `frame-src` for the board preview only) must never reach the superadmin. Exported for the test.
 */
export const DIRECTIVES: Record<'superadmin' | 'cabinet', string[]> = {
  superadmin: [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ],
  cabinet: [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ],
};

export function cspFor(zone: 'superadmin' | 'cabinet'): string {
  return DIRECTIVES[zone].join('; ');
}

export function registerZoneHeaders(app: FastifyInstance, config: Config): void {
  app.addHook('onSend', async (req, reply) => {
    const zone = zoneOf(pathnameOf(req.url), config);
    if (zone === 'other') return;
    reply.header('content-security-policy', cspFor(zone));
    reply.header('x-robots-tag', NOINDEX);
  });
}
