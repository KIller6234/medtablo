// Security headers per zone (ADR 0027). The static pages are served by nginx, which uses the same
// policies (deploy/nginx-site.conf, task R1.4c); the server applies them to its own answers under the
// base paths and to /api/platform, so a dev server or a missing nginx rule never leaves a gap.
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Config } from './config.js';
import { pathnameOf } from './request-path.js';

export type Zone = 'superadmin' | 'cabinet' | 'widget' | 'other';

const PLATFORM_API = '/api/platform';
/** The website widget (ADR 0040): the page and its public data. `/widget.js` is NOT in this zone. */
const WIDGET_PAGE = '/widget';
const WIDGET_API = '/api/widget';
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
  if (under(pathname, WIDGET_PAGE) || under(pathname, WIDGET_API)) return 'widget';
  return 'other';
}

/**
 * Two separate lists on purpose (identical today): a later loosening of the cabinet must never reach
 * the superadmin. Neither has `frame-src`: they fall back to `default-src 'self'`, i.e. no foreign frame,
 * and there is NO iframe preview of the board in the cabinet (ADR 0029). Exported for the test.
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

/**
 * The board (the site root and `/assets/`, `/sw.js`; R1.4e). Same strictness as the zones: the player
 * bundle has no inline script and no inline `<style>`, its styles come from one hashed CSS file, and
 * the few dynamic values (`style={...}` in React) are set through the CSSOM (`el.style.setProperty`),
 * which `style-src` does not govern. So no `unsafe-inline`, and no `https:` (no web fonts or external CSS).
 * `connect-src 'self'` covers `/api` and the same-origin WebSocket `/ws`; the worker falls back to
 * `script-src`; the siren is WebAudio (no `media-src`). `upgrade-insecure-requests` is left out as in the zones (HSTS).
 * `frame-src https:` is the ONE loosening, and only here (ADR 0029, the block with a foreign page): the
 * organization is unknown before a screen is paired, so a static policy cannot name its hosts. The
 * allowlist is enforced by the server on save and by the player before it draws the frame (the same
 * function, `parseEmbedUrl` of packages/shared); `script-src 'self'` keeps anyone else from creating a frame.
 * Own list on purpose: the board must never inherit a later loosening of a zone, or the other way round.
 */
export const BOARD_DIRECTIVES: string[] = [
  "default-src 'self'",
  "script-src 'self'",
  "script-src-attr 'none'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  'frame-src https:',
  "frame-ancestors 'none'",
];

/** The one lock-down a route may set itself (the user-uploaded logo): nothing in the file may run or load. */
export const LOCKED_RESPONSE_CSP = "default-src 'none'; sandbox";

export function boardCsp(): string {
  return BOARD_DIRECTIVES.join('; ');
}

export function cspFor(zone: 'superadmin' | 'cabinet'): string {
  return DIRECTIVES[zone].join('; ');
}

/** What a widget answer carries unless its route allowed a list of sites: nobody may frame it. */
export const WIDGET_LOCKED_CSP = "default-src 'none'; frame-ancestors 'none'";
const framable = new WeakSet<FastifyReply>();

/**
 * THE one way out of `frame-ancestors 'none'`: the widget page route names its policy. `onSend` then
 * keeps it and drops helmet's `X-Frame-Options` (it cannot express a list and the old value would win).
 */
export function allowFraming(reply: FastifyReply, csp: string): void {
  framable.add(reply);
  reply.header('content-security-policy', csp);
  reply.header('cross-origin-resource-policy', 'cross-origin');
}

export function registerZoneHeaders(app: FastifyInstance, config: Config): void {
  app.addHook('onSend', async (req, reply) => {
    const zone = zoneOf(pathnameOf(req.url), config);
    // A route that locked its own response down (a downloaded file of a user) keeps that policy in
    // every zone: the superadmin's own policy would allow what the lock forbids.
    if (zone !== 'other' && reply.getHeader('content-security-policy') === LOCKED_RESPONSE_CSP) {
      reply.header('x-robots-tag', NOINDEX);
      return;
    }
    if (zone === 'other') {
      // A route that locked its own response down (exactly `LOCKED_RESPONSE_CSP`, the user-uploaded
      // logo) keeps that policy; every other response gets the board one instead of helmet's default
      // (which allows `https:` and inline styles).
      if (reply.getHeader('content-security-policy') === LOCKED_RESPONSE_CSP) return;
      reply.header('content-security-policy', boardCsp());
      return;
    }
    if (zone === 'widget') {
      reply.header('x-robots-tag', 'noindex');
      if (framable.has(reply)) {
        // helmet wrote it straight to the node response.
        reply.raw.removeHeader('x-frame-options');
        reply.removeHeader('x-frame-options');
      } else {
        reply.header('content-security-policy', WIDGET_LOCKED_CSP);
      }
      return;
    }
    reply.header('content-security-policy', cspFor(zone));
    reply.header('x-robots-tag', NOINDEX);
  });
}
