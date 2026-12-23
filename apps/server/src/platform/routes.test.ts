// The platform route table: every route is guarded, each with the roles of the ADR 0017 table, and
// every change needs a reason and is journalled in its own transaction.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { validate } from '../http-errors.js';
import { reasonSchema, writePlatformAudit } from './audit.js';
import { platformGuard } from './guard.js';
import type { PlatformModule } from './modules.js';
import {
  CLIENT_ORIGIN,
  errCode,
  makePlatformKit,
  PLATFORM_ORIGIN,
  type PlatformKit,
  type TestUser,
} from './test-kit.js';

/** A stand-in for the modules of later tasks: one route per kind of access. */
const probe: PlatformModule = (scope, { db, clientIp }) => {
  scope.get('/probe/any', { onRequest: platformGuard() }, async (req) => ({
    role: req.platform!.user.role,
  }));
  scope.post('/probe/owner', { onRequest: platformGuard('owner') }, async (req) => {
    const body = validate(req).body(
      z.object({ reason: reasonSchema, fail: z.boolean().optional() }),
    );
    return db.$transaction(async (tx) => {
      await writePlatformAudit(tx, {
        actor: req.platform!.user,
        ip: clientIp(req),
        action: 'probe.change',
        entity: 'probe',
        entityId: 'p1',
        before: { at: new Date('2026-01-01T00:00:00Z'), name: 'old', passwordHash: 'h' },
        after: { name: 'x'.repeat(500) },
        reason: body.reason,
      });
      if (body.fail) throw new Error('the change failed');
      return { ok: true };
    });
  });
};

/** Roles that may call each platform route (`public` = no session). A new route must be listed. */
const ACCESS: Record<string, 'public' | string[]> = {
  'POST /api/platform/auth/login': 'public',
  'POST /api/platform/auth/logout': 'public',
  // ADR 0038: "sign out everywhere" and the step-up code for the sensitive actions
  'POST /api/platform/auth/logout-all': ['owner', 'manager', 'partner'],
  'POST /api/platform/auth/step-up': ['owner', 'manager', 'partner'],
  // Setup link of the first superadmin (ADR 0023): valid link only, no session.
  'GET /api/platform/auth/setup': 'public',
  'POST /api/platform/auth/setup/start': 'public',
  'POST /api/platform/auth/setup/complete': 'public',
  'GET /api/platform/auth/me': ['owner', 'manager', 'partner'],
  'HEAD /api/platform/auth/me': ['owner', 'manager', 'partner'],
  'GET /api/platform/probe/any': ['owner', 'manager'],
  'HEAD /api/platform/probe/any': ['owner', 'manager'],
  'POST /api/platform/probe/owner': ['owner'],
  // products/ (ДП-1), screens/ (СА-5), journal/ (СА-13)
  'GET /api/platform/products': ['owner', 'manager'],
  'HEAD /api/platform/products': ['owner', 'manager'],
  'PATCH /api/platform/products/:code': ['owner'],
  'GET /api/platform/screens': ['owner', 'manager'],
  'HEAD /api/platform/screens': ['owner', 'manager'],
  'GET /api/platform/screens/clients': ['owner', 'manager'],
  'HEAD /api/platform/screens/clients': ['owner', 'manager'],
  'POST /api/platform/screens/:id/unpair': ['owner'],
  // apk/ (СА-6, ADR 0025)
  'GET /api/platform/apk/releases': ['owner', 'manager'],
  'HEAD /api/platform/apk/releases': ['owner', 'manager'],
  'POST /api/platform/apk/releases': ['owner'],
  'PATCH /api/platform/apk/releases/:id': ['owner'],
  'POST /api/platform/apk/releases/:id/revoke': ['owner'],
  'GET /api/platform/journal': ['owner'],
  'HEAD /api/platform/journal': ['owner'],
  'GET /api/platform/journal/export.csv': ['owner'],
  'GET /api/platform/journal/options': ['owner'],
  'HEAD /api/platform/journal/options': ['owner'],
  // branding/ (СА-17)
  'GET /api/platform/clients/:id/branding': ['owner', 'manager'],
  'HEAD /api/platform/clients/:id/branding': ['owner', 'manager'],
  'PATCH /api/platform/clients/:id/branding': ['owner', 'manager'],
  'PUT /api/platform/clients/:id/logo': ['owner', 'manager'],
  // impersonation/ (А1): the permission itself is checked in auth/impersonation.test.ts
  'POST /api/platform/clients/:id/impersonate': ['owner', 'manager'],
  'PATCH /api/platform/users/:id/impersonation': ['owner'],
  // team/ (СА-11): the platform owner only
  'GET /api/platform/team': ['owner'],
  'HEAD /api/platform/team': ['owner'],
  'POST /api/platform/team': ['owner'],
  'PATCH /api/platform/team/:id/role': ['owner'],
  'POST /api/platform/team/:id/disable': ['owner'],
  'POST /api/platform/team/:id/enable': ['owner'],
  'POST /api/platform/team/:id/reset': ['owner'],
  // support/ (СА-8, ADR 0047) and kb/: the owner and the manager
  'GET /api/platform/support/tickets': ['owner', 'manager'],
  'HEAD /api/platform/support/tickets': ['owner', 'manager'],
  'GET /api/platform/support/clients': ['owner', 'manager'],
  'HEAD /api/platform/support/clients': ['owner', 'manager'],
  'GET /api/platform/support/tickets/:id': ['owner', 'manager'],
  'HEAD /api/platform/support/tickets/:id': ['owner', 'manager'],
  'POST /api/platform/support/tickets/:id/reply': ['owner', 'manager'],
  'PATCH /api/platform/support/tickets/:id': ['owner', 'manager'],
  'POST /api/platform/support/tickets/:id/notes': ['owner', 'manager'],
  'GET /api/platform/support/attachments/:id': ['owner', 'manager'],
  'HEAD /api/platform/support/attachments/:id': ['owner', 'manager'],
  'GET /api/platform/field-schemas': ['owner', 'manager'],
  'HEAD /api/platform/field-schemas': ['owner', 'manager'],
  'POST /api/platform/field-schemas': ['owner', 'manager'],
  'GET /api/platform/field-schemas/:id': ['owner', 'manager'],
  'HEAD /api/platform/field-schemas/:id': ['owner', 'manager'],
  'PUT /api/platform/field-schemas/:id': ['owner', 'manager'],
  'GET /api/platform/field-schemas/:id/revisions/:version': ['owner', 'manager'],
  'HEAD /api/platform/field-schemas/:id/revisions/:version': ['owner', 'manager'],
  'POST /api/platform/field-schemas/:id/excel-template': ['owner', 'manager'],
  'POST /api/platform/field-schemas/:id/excel-validate': ['owner', 'manager'],
  'GET /api/platform/kb/articles': ['owner', 'manager'],
  'HEAD /api/platform/kb/articles': ['owner', 'manager'],
  'POST /api/platform/kb/articles': ['owner', 'manager'],
  'PUT /api/platform/kb/articles/:id': ['owner', 'manager'],
  'DELETE /api/platform/kb/articles/:id': ['owner', 'manager'],
  // settings/ (СА-12, ADR 0048): both read, the owner changes
  'GET /api/platform/settings': ['owner', 'manager'],
  'HEAD /api/platform/settings': ['owner', 'manager'],
  'PATCH /api/platform/settings': ['owner'],
  'PUT /api/platform/settings/:key': ['owner'],
  'DELETE /api/platform/settings/:key': ['owner'],
  'POST /api/platform/settings/test-mail': ['owner'],
  // partners/ (СА-10, ADR 0050): the platform side. Quota, scheme, assignment and accruals: the owner and
  // the manager; suspension, logins, "paid", "cancelled" and deletion: the owner with a fresh step-up
  'GET /api/platform/partners': ['owner', 'manager'],
  'HEAD /api/platform/partners': ['owner', 'manager'],
  'POST /api/platform/partners': ['owner', 'manager'],
  'GET /api/platform/partners/options': ['owner', 'manager'],
  'HEAD /api/platform/partners/options': ['owner', 'manager'],
  'GET /api/platform/partners/report': ['owner', 'manager'],
  'HEAD /api/platform/partners/report': ['owner', 'manager'],
  'GET /api/platform/partners/:id': ['owner', 'manager'],
  'HEAD /api/platform/partners/:id': ['owner', 'manager'],
  'PATCH /api/platform/partners/:id': ['owner', 'manager'],
  'POST /api/platform/partners/:id/suspend': ['owner'],
  'POST /api/platform/partners/:id/restore': ['owner'],
  'POST /api/platform/partners/:id/delete': ['owner'],
  'POST /api/platform/clients/:id/partner': ['owner', 'manager'],
  'POST /api/platform/partners/:id/users': ['owner'],
  'POST /api/platform/partners/:id/users/:userId/disable': ['owner'],
  'POST /api/platform/partners/:id/users/:userId/enable': ['owner'],
  'POST /api/platform/partners/:id/users/:userId/reset': ['owner'],
  'GET /api/platform/partners/:id/accruals': ['owner', 'manager'],
  'HEAD /api/platform/partners/:id/accruals': ['owner', 'manager'],
  'GET /api/platform/partners/:id/report': ['owner', 'manager'],
  'HEAD /api/platform/partners/:id/report': ['owner', 'manager'],
  'POST /api/platform/partners/:id/accruals': ['owner', 'manager'],
  'POST /api/platform/partners/:id/accruals/:accrualId/paid': ['owner'],
  'POST /api/platform/partners/:id/accruals/:accrualId/cancel': ['owner'],
  // the partner's own cabinet: ONLY the partner (no staff role; the owner has no business there)
  'GET /api/platform/partner/overview': ['partner'],
  'HEAD /api/platform/partner/overview': ['partner'],
  'GET /api/platform/partner/clients': ['partner'],
  'HEAD /api/platform/partner/clients': ['partner'],
  'GET /api/platform/partner/clients/options': ['partner'],
  'HEAD /api/platform/partner/clients/options': ['partner'],
  'GET /api/platform/partner/clients/:id': ['partner'],
  'HEAD /api/platform/partner/clients/:id': ['partner'],
  'POST /api/platform/partner/clients': ['partner'],
  'POST /api/platform/partner/clients/:id/entitlements': ['partner'],
  'POST /api/platform/partner/clients/:id/owner-invitation': ['partner'],
  'GET /api/platform/partner/accruals': ['partner'],
  'HEAD /api/platform/partner/accruals': ['partner'],
  'GET /api/platform/partner/report': ['partner'],
  'HEAD /api/platform/partner/report': ['partner'],
  // clients/ (СА-2, ДП-2, ДП-3, ДП-8)
  'GET /api/platform/clients': ['owner', 'manager'],
  'HEAD /api/platform/clients': ['owner', 'manager'],
  'POST /api/platform/clients': ['owner', 'manager'],
  'GET /api/platform/clients/options': ['owner', 'manager'],
  'HEAD /api/platform/clients/options': ['owner', 'manager'],
  'GET /api/platform/clients/:id': ['owner', 'manager'],
  'HEAD /api/platform/clients/:id': ['owner', 'manager'],
  'GET /api/platform/clients/:id/history': ['owner', 'manager'],
  'HEAD /api/platform/clients/:id/history': ['owner', 'manager'],
  'GET /api/platform/monitoring': ['owner', 'manager'],
  'HEAD /api/platform/monitoring': ['owner', 'manager'],
  'GET /api/platform/dashboard': ['owner', 'manager'],
  'HEAD /api/platform/dashboard': ['owner', 'manager'],
  'GET /api/platform/clients/:id/access-schedule': ['owner', 'manager'],
  'HEAD /api/platform/clients/:id/access-schedule': ['owner', 'manager'],
  'PATCH /api/platform/clients/:id/limits': ['owner', 'manager'],
  'POST /api/platform/clients/:id/branches': ['owner', 'manager'],
  'PATCH /api/platform/clients/:id/branches/:branchId': ['owner', 'manager'],
  'POST /api/platform/clients/:id/owner': ['owner', 'manager'],
  'POST /api/platform/clients/:id/owner-invitation': ['owner', 'manager'],
  'DELETE /api/platform/clients/:id/owner-invitation': ['owner', 'manager'],
  'POST /api/platform/clients/:id/entitlements': ['owner', 'manager'],
  'POST /api/platform/clients/:id/entitlements/:entitlementId/status': ['owner', 'manager'],
  'POST /api/platform/clients/:id/entitlements/:entitlementId/extend': ['owner', 'manager'],
  // `closed` is final: the owner only, with the typed name and a fresh code (ADR 0038)
  'POST /api/platform/clients/:id/entitlements/:entitlementId/close': ['owner'],
  'POST /api/platform/entitlements/bulk-extend': ['owner'],
  // soft delete of a client: the owner, the typed name and a fresh code
  'POST /api/platform/clients/:id/delete': ['owner'],
};

let k: PlatformKit;
const cookies: Record<string, string> = {};
let owner: TestUser;
let partnerId = '';
beforeAll(async () => {
  k = await makePlatformKit({
    prefix: 'proutes',
    // Four routes of the settings share the per-address write limit; the table calls each one many times.
    app: { platform: { modules: [probe], bulkRateLimit: { max: 1000, timeWindowMs: 60_000 } } },
  });
  owner = await k.user('owner', 'owner');
  cookies.owner = await k.session(owner);
  cookies.manager = await k.session(await k.user('manager', 'manager'));
  partnerId = await k.partner('table');
  cookies.partner = await k.session(await k.user('partner', 'partner', partnerId));
  for (const role of ['tech', 'support', 'accountant'] as const) {
    // These roles cannot sign in; a session created by hand must still open nothing.
    const user = await k.user(role, 'owner');
    cookies[role] = await k.session(user);
    await k.db.platformUser.update({ where: { id: user.id }, data: { role } });
  }
}, 600_000);
afterAll(async () => {
  await k.close();
});

const platformRoutes = () => k.app.routeTable.filter((r) => r.url.startsWith('/api/platform'));
/** Routes that also want a header from our own client (a GET with a side effect: СА-13 export). */
const OWN_CLIENT: Record<string, Record<string, string>> = {
  '/api/platform/journal/export.csv': { 'x-requested-with': 'fetch' },
};

const call = (
  method: string,
  url: string,
  who?: string,
  payload?: unknown,
  extra: Record<string, string> = {},
) =>
  k.app.inject({
    method: method as 'POST',
    url,
    headers: {
      origin: PLATFORM_ORIGIN,
      ...extra,
      ...(who ? { cookie: cookies[who]! } : {}),
      ...(typeof payload === 'string' ? { 'content-type': 'application/json' } : {}),
    },
    ...(payload !== undefined ? { payload: payload as string } : {}),
  });

describe('platform route table', () => {
  it('lists exactly the expected routes with their roles', () => {
    const actual = Object.fromEntries(
      platformRoutes().map((r) => [`${r.method} ${r.url}`, r.platformRoles ?? 'public']),
    );
    expect(actual).toEqual(ACCESS);
    for (const r of platformRoutes()) expect(r.guarded).toBe(r.platformRoles !== undefined);
  });

  it('401 anonymous, 403 for every role outside the list, before the body is parsed', async () => {
    for (const [route, roles] of Object.entries(ACCESS)) {
      if (roles === 'public') continue;
      const [method, url] = route.split(' ') as [string, string];
      const body = method === 'POST' || method === 'PATCH' ? '{"broken": ' : undefined;
      expect([route, (await call(method, url, undefined, body)).statusCode]).toEqual([route, 401]);
      for (const who of ['owner', 'manager', 'partner', 'tech', 'support', 'accountant']) {
        // A manager passes the role check and is refused by the permission (impersonation.test.ts).
        if (who === 'manager' && url.endsWith('/impersonate')) continue;
        const allowed = roles.includes(who);
        // Signing out everywhere would end the sessions of this very test (step-up.test.ts).
        if (allowed && url.endsWith('/auth/logout-all')) continue;
        const res = await call(method, url, who, body, OWN_CLIENT[url]);
        // The sensitive routes answer an allowed role with 403 step_up_required (ADR 0038): not a role refusal.
        const refusedByRole = res.statusCode === 403 && !res.body.includes('step_up_required');
        expect([route, who, refusedByRole]).toEqual([route, who, !allowed]);
        expect(res.statusCode).not.toBe(401);
      }
    }
  });

  it('the export is refused to the owner too without a header of our own client', async () => {
    const url = '/api/platform/journal/export.csv';
    const res = await call('GET', url, 'owner');
    expect([res.statusCode, errCode(res)]).toEqual([403, 'forbidden']);
    expect(
      (await call('GET', url, 'owner', undefined, { 'sec-fetch-site': 'cross-site' })).statusCode,
    ).toBe(403);
    expect(
      (await call('GET', url, 'owner', undefined, { 'sec-fetch-site': 'same-origin' })).statusCode,
    ).toBe(200);
  });

  it('a module route without platformGuard stops the start (deny by default)', async () => {
    const bad: PlatformModule = (scope) => {
      scope.get('/probe/open', async () => ({}));
    };
    await expect(
      makePlatformKit({ prefix: 'pbad', app: { platform: { modules: [bad] } } }),
    ).rejects.toThrow(/platformGuard/);
  });

  it('a client Origin cannot change anything', async () => {
    const res = await k.app.inject({
      method: 'POST',
      url: '/api/platform/probe/owner',
      headers: { origin: CLIENT_ORIGIN, cookie: cookies.owner! },
      payload: { reason: 'because' },
    });
    expect(errCode(res)).toBe('csrf_origin');
  });
});

describe('writePlatformAudit', () => {
  const rows = () =>
    k.db.auditLog.findMany({ where: { action: 'probe.change', userId: owner.id } });

  it.each([{}, { reason: '' }, { reason: '   ' }, { reason: 'x'.repeat(501) }])(
    '400 and no row for %j',
    async (body) => {
      const res = await call('POST', '/api/platform/probe/owner', 'owner', body);
      expect(res.statusCode).toBe(400);
      expect(await rows()).toEqual([]);
    },
  );

  it('refuses a blank reason even when a route forgot the schema', async () => {
    await expect(
      k.db.$transaction((tx) =>
        writePlatformAudit(tx, {
          actor: { id: owner.id, email: owner.email },
          ip: null,
          action: 'probe.change',
          entity: 'probe',
          reason: '  ',
        }),
      ),
    ).rejects.toMatchObject({ statusCode: 400, code: 'reason_required' });
  });

  it('is rolled back together with the change', async () => {
    const res = await call('POST', '/api/platform/probe/owner', 'owner', {
      reason: 'because',
      fail: true,
    });
    expect(res.statusCode).toBe(500);
    expect(await rows()).toEqual([]);
  });

  it('stores who, what, before, after and why; secrets are redacted, texts are not cut', async () => {
    const res = await call('POST', '/api/platform/probe/owner', 'owner', {
      reason: ' contract 7 ',
    });
    expect(res.statusCode).toBe(200);
    const [row] = await rows();
    expect(row).toMatchObject({
      actorType: 'platform',
      actor: owner.email,
      organizationId: null,
      entity: 'probe',
      entityId: 'p1',
      reason: 'contract 7',
      before: { at: '2026-01-01T00:00:00.000Z', name: 'old', passwordHash: '[redacted]' },
      after: { name: 'x'.repeat(500) },
    });
    expect(row!.ip).toBeTruthy();
  });
});
