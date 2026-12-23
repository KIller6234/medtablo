import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeKit, ORIGIN, type Kit } from '../screens/test-kit.js';
import { AUTH_BODY_LIMIT } from './routes.js';

let k: Kit;
beforeAll(async () => {
  k = await makeKit({ prefix: 'grd' });
}, 600_000);
afterAll(async () => {
  await k.close();
});

/**
 * Routes that are public on purpose, as exact METHOD + URL pairs (a new route under the same prefix
 * must not slip through). Player routes authenticate by screen token in their own `onRequest`; that
 * is covered by screens/screens.security.test.ts (401 without or with a wrong token).
 * `GET /ws/player` is the screen WebSocket: public at HTTP level, it authenticates by its first
 * message (`auth` + screen token), checks Origin by hand and has per-IP limits before the upgrade;
 * covered by realtime/ws-player.test.ts. There is deliberately NO `HEAD /ws/player`.
 */
const PUBLIC = new Set([
  'OPTIONS *',
  'POST /api/auth/login',
  'POST /api/auth/logout',
  // The ticket of a support session is spent here (ADR 0019); Origin-checked and rate limited.
  'POST /api/auth/impersonation/exchange',
  'POST /api/auth/invitations/accept',
  'POST /api/auth/password-reset/request',
  'POST /api/auth/password-reset/confirm',
  // The mailed link of the e-mail confirmation is the proof (ADR 0028).
  'POST /api/auth/email-verification/confirm',
  // Superadmin sign-in and sign-out (Origin-checked); roles of the rest: platform/routes.test.ts.
  'POST /api/platform/auth/login',
  'POST /api/platform/auth/logout',
  // Setup link of the first superadmin (ADR 0023): a valid one-time link instead of a session.
  'GET /api/platform/auth/setup',
  'POST /api/platform/auth/setup/start',
  'POST /api/platform/auth/setup/complete',
  'POST /api/player/pair/request',
  'GET /api/player/pair/status',
  'HEAD /api/player/pair/status',
  'GET /api/player/state',
  'HEAD /api/player/state',
  'POST /api/player/heartbeat',
  // Content-addressed logo image (an <img> cannot send a token; the SHA-256 is the capability).
  // The branded sign-in page (СА-17): name, logo and colour of one clinic, rate limited.
  'GET /api/public/branding/:key',
  'HEAD /api/public/branding/:key',
  'GET /api/player/logo/:address',
  'HEAD /api/player/logo/:address',
  'GET /ws/player',
  // OTA update check and APK download (P1.14): authenticate by screen token (`createRequireScreen`)
  // in their own onRequest, with per-IP and per-screen limits; covered by apk/android-routes tests.
  'GET /api/android/update',
  'HEAD /api/android/update',
  'GET /api/android/apk/:id',
  'HEAD /api/android/apk/:id',
  'GET /api/health',
  'HEAD /api/health',
  // The schedule widget on a clinic's site (ADR 0040): a public key instead of a session, only an
  // allow-list of schedule fields, rate limited; covered by widget/widget.test.ts.
  'GET /widget/:key',
  'HEAD /widget/:key',
  'GET /api/widget/:key/schedule',
  'HEAD /api/widget/:key/schedule',
  // The public API (ADR 0043): an API key instead of a session, GET only, limited per address and key;
  // covered by public-api/public-api.test.ts.
  'GET /api/public/v1/schedule',
  // Dev-only queue stand-in (not registered in production); it checks its own Bearer key.
  'GET /api/dev/queue-mock',
  'HEAD /api/dev/queue-mock',
]);
/** Admin-only routes (editor and viewer get 403). Everything else guarded is open to admin + editor writes. */
const ADMIN_ONLY = new Set([
  'POST /api/screens/:id/unpair',
  'POST /api/screens/bulk/unpair',
  'PUT /api/appearance',
  'PUT /api/organization',
  // Owner only (appearance/branding.test.ts proves that an administrator is refused too).
  'PUT /api/organization/branding',
  'PUT /api/settings/organization/logo',
  'DELETE /api/settings/organization/logo',
  // Board background and footer (ADR 0045): the owner, like the rest of the brand.
  'PUT /api/organization/board-brand',
  'PUT /api/organization/board-brand/background',
  'DELETE /api/organization/board-brand/background',
  'PUT /api/settings/lang-rotation',
  // The block with a foreign page (ADR 0029): the allowlist is a security setting.
  'PUT /api/settings/embed',
  'POST /api/settings/embed/probe',
  'PUT /api/settings/alerts',
  'PUT /api/settings/queue',
  'POST /api/settings/queue/check',
  'POST /api/languages',
  'PATCH /api/languages/:code',
  'DELETE /api/languages/:code',
  'PATCH /api/languages/:code/strings',
  'POST /api/languages/import/preview',
  'POST /api/languages/import/commit',
  'POST /api/users',
  'PATCH /api/users/:id',
  'PUT /api/users/:id/branches',
  'PUT /api/users/:id/password',
  'PUT /api/users/:id/email',
  'POST /api/invitations',
  'DELETE /api/invitations/:id',
  'DELETE /api/users/:id',
  // Owner only (users/owner.test.ts proves that an administrator is refused too).
  'POST /api/users/:id/transfer-ownership',
  // Keys of the site widget (ADR 0040): publishing the schedule is the administrator's call.
  'POST /api/widget-keys',
  'PATCH /api/widget-keys/:id',
  'POST /api/widget-keys/:id/regenerate',
  'DELETE /api/widget-keys/:id',
  // API keys (ADR 0043): opening the schedule to a third party is the administrator's call.
  'POST /api/api-keys',
  'POST /api/api-keys/:id/regenerate',
  'DELETE /api/api-keys/:id',
  // Mail texts (ADR 0044): the administrator of the clinic only.
  'PUT /api/mail-templates/:kind/:lang',
  'DELETE /api/mail-templates/:kind/:lang',
  'POST /api/mail-templates/preview',
  // Letters about offline screens (ADR 0046): the administrator of the clinic only.
  'PUT /api/offline-notify',
  // Requests to support (ADR 0047): the administrator of the clinic only, reading included.
  'POST /api/support/tickets',
  'POST /api/support/tickets/:id/messages',
  // Own fields of the clinic (ADR 0049): the administrator of the clinic only.
  'PUT /api/field-schemas/:productCode/custom-fields',
]);
/** Mutating routes every role (the viewer too) may call: it only changes the caller's own account. */
const ANY_ROLE = new Set([
  'POST /api/account/password',
  'POST /api/auth/impersonation/end',
  'POST /api/account/email-verification/resend',
]);
/** Admin-only reads. */
const ADMIN_ONLY_GET = new Set([
  'GET /api/audit',
  'GET /api/users',
  'GET /api/branches',
  'GET /api/invitations',
  'GET /api/widget-keys',
  'GET /api/api-keys',
  'GET /api/mail-templates',
  'GET /api/offline-notify',
  'GET /api/support/tickets',
  'GET /api/support/tickets/:id',
  'GET /api/support/attachments/:id',
]);
const key = (r: { method: string; url: string }) => `${r.method} ${r.url}`;
const isPublic = (r: { method: string; url: string }) => PUBLIC.has(key(r));

// The onRoute hook that builds `routeTable` (app.ts) must stay above every route registration.
describe('route table', () => {
  it('every non-public route carries the shared guard() onRequest hook', () => {
    const unguarded = k.app.routeTable.filter((r) => !r.guarded && !isPublic(r)).map(key);
    expect(unguarded).toEqual([]);
    expect(k.app.routeTable.filter((r) => r.guarded).length).toBeGreaterThan(30);
    // The allow-list has no stale entries either.
    const known = new Set(k.app.routeTable.map(key));
    expect([...PUBLIC].filter((p) => !known.has(p))).toEqual([]);
  });
});

// The client roles below mean nothing to the superadmin routes (platform/routes.test.ts).
const clientRoutes = () => k.app.routeTable.filter((r) => r.guarded && !r.platformRoles);
const mutating = () =>
  clientRoutes().filter((r) => ['POST', 'PUT', 'PATCH', 'DELETE'].includes(r.method));
const withBody = (r: { method: string; url: string }, who: string | undefined, body: string) =>
  k.app.inject({
    method: r.method as 'POST',
    url: r.url.replace(/:\w+/g, 'x'),
    payload: body,
    headers: {
      'content-type': 'application/json',
      origin: ORIGIN,
      ...(who ? { cookie: who } : {}),
    },
  });
const BROKEN = '{"broken": ';
// Just over the global 1 MiB limit: the 401 still wins over the 413.
const HUGE = JSON.stringify({ pad: 'x'.repeat(1024 * 1024) });

describe('auth runs before the body is read (every mutating route)', () => {
  it('anonymous caller: 401 for a broken and for a huge body', async () => {
    const routes = mutating();
    expect(routes.length).toBeGreaterThan(15);
    for (const r of routes) {
      for (const body of [BROKEN, HUGE]) {
        const res = await withBody(r, undefined, body);
        expect([key(r), res.statusCode]).toEqual([key(r), 401]);
        expect((res.json() as { error: { code: string } }).error.code).toBe('unauthorized');
      }
    }
  }, 60_000);

  it('viewer: 403 for a broken body (never a 400 from parsing)', async () => {
    const cookie = await k.login('viewer');
    for (const r of mutating().filter((r) => !ANY_ROLE.has(key(r)))) {
      const res = await withBody(r, cookie, BROKEN);
      expect([key(r), res.statusCode]).toEqual([key(r), 403]);
      expect((res.json() as { error: { code: string } }).error.code).toBe('forbidden');
    }
  }, 60_000);

  it('editor: 403 before parsing on every admin-only mutating route, not on the shared ones', async () => {
    const cookie = await k.login('editor');
    const adminOnly = mutating().filter((r) => ADMIN_ONLY.has(key(r)));
    expect(adminOnly).toHaveLength(ADMIN_ONLY.size);
    for (const r of adminOnly) {
      const res = await withBody(r, cookie, BROKEN);
      expect([key(r), res.statusCode]).toEqual([key(r), 403]);
    }
    for (const r of mutating().filter((r) => !ADMIN_ONLY.has(key(r)))) {
      const res = await withBody(r, cookie, BROKEN);
      expect([key(r), res.statusCode === 403]).toEqual([key(r), false]);
    }
  }, 60_000);

  it('GET routes: anonymous 401, viewer 403 only on the admin ones', async () => {
    const gets = clientRoutes().filter((r) => r.method === 'GET');
    const cookie = await k.login('viewer');
    for (const r of gets) {
      const url = r.url.replace(/:\w+/g, 'de');
      expect((await k.app.inject({ method: 'GET', url })).statusCode).toBe(401);
      const v = await k.app.inject({ method: 'GET', url, headers: { cookie } });
      // A product that the test clinic has no access to answers 403 `product_not_available` (education):
      // that is not the role guard, which answers `forbidden`.
      const byRole =
        v.statusCode === 403 &&
        (v.json() as { error: { code: string } }).error.code === 'forbidden';
      expect([key(r), byRole]).toEqual([key(r), ADMIN_ONLY_GET.has(key(r))]);
    }
  });

  it('valid users are unchanged: an invalid body is a 400 for an admin', async () => {
    const cookie = await k.login('admin');
    const res = await withBody({ method: 'PUT', url: '/api/appearance' }, cookie, BROKEN);
    expect(res.statusCode).toBe(400);
    const ok = await k.call('PUT', '/api/appearance', 'admin', { theme: 'green', largeText: true });
    expect(ok.statusCode).toBe(200);
  });
});

describe('login and logout body limit', () => {
  it('login above 4 KiB is 413, a normal login still works', async () => {
    const big = JSON.stringify({ login: 'a', password: 'p'.repeat(AUTH_BODY_LIMIT) });
    const res = await withBody({ method: 'POST', url: '/api/auth/login' }, undefined, big);
    expect(res.statusCode).toBe(413);
    const out = await withBody({ method: 'POST', url: '/api/auth/logout' }, undefined, big);
    expect(out.statusCode).toBe(413);
    expect(await k.login('admin')).toContain('=');
  });
});
