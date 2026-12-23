// Step-up TOTP (R1.4d, ADR 0038): the sensitive actions need a fresh authenticator code, given to
// POST /auth/step-up; the mark lives 5 minutes on that session only. Plus the idle timeout of a
// session and "sign out everywhere".
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  errCode,
  makePlatformKit,
  PLATFORM_ORIGIN,
  type PlatformKit,
  type TestUser,
} from './test-kit.js';

const MIN = 60_000;
let k: PlatformKit;
let owner: TestUser;
let manager: TestUser;

beforeAll(async () => {
  k = await makePlatformKit({ prefix: 'pstep' });
  owner = await k.user('owner', 'owner');
  manager = await k.user('manager', 'manager');
}, 600_000);
afterAll(async () => {
  await k.close();
});

const call = (
  method: 'GET' | 'POST' | 'PATCH' | 'PUT',
  url: string,
  cookie: string,
  payload?: unknown,
  headers: Record<string, string> = {},
) =>
  k.app.inject({
    method,
    url: `/api/platform${url}`,
    headers: { origin: PLATFORM_ORIGIN, cookie, ...headers },
    ...(payload === undefined ? {} : { payload: payload as object }),
  });
const me = (cookie: string) => call('GET', '/auth/me', cookie);

describe('POST /auth/step-up', () => {
  it('is for a session only', async () => {
    const res = await k.app.inject({
      method: 'POST',
      url: '/api/platform/auth/step-up',
      payload: { code: '123456' },
      headers: { origin: PLATFORM_ORIGIN },
    });
    expect(res.statusCode).toBe(401);
  });

  it.each(['owner', 'manager'] as const)('a %s gets a 5 minute mark', async (role) => {
    const user = role === 'owner' ? owner : manager;
    const cookie = await k.session(user);
    expect(((await me(cookie)).json() as { stepUpUntil: string | null }).stepUpUntil).toBeNull();
    k.advance(30_000);
    const res = await k.stepUpRaw(cookie, k.code(user));
    expect(res.statusCode).toBe(200);
    const body = res.json() as { until: string; ttlSeconds: number };
    expect(Date.parse(body.until)).toBe(k.now() + 5 * MIN);
    expect(body.ttlSeconds).toBe(300);
    expect(((await me(cookie)).json() as { stepUpUntil: string }).stepUpUntil).toBe(body.until);
  });

  it.each(['', '12345', '1234567', 'abcdef', '12 456'])('400 for the code %j', async (code) => {
    const cookie = await k.session(owner);
    expect((await k.stepUpRaw(cookie, code)).statusCode).toBe(400);
  });

  it('refuses the code of the sign-in: the step must be new', async () => {
    const cookie = await k.session(owner);
    const res = await k.stepUpRaw(cookie, k.code(owner));
    expect([res.statusCode, errCode(res)]).toEqual([400, 'step_up_invalid']);
  });

  it('refuses a step twice, also two at once', async () => {
    const cookie = await k.session(owner);
    k.advance(30_000);
    const code = k.code(owner);
    const [a, b] = await Promise.all([k.stepUpRaw(cookie, code), k.stepUpRaw(cookie, code)]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 400]);
    expect((await k.stepUpRaw(cookie, code)).statusCode).toBe(400);
  });

  it('one wrong step moves nothing: a wrong code leaves the account usable', async () => {
    const cookie = await k.session(owner);
    k.advance(30_000);
    const wrong = [-1, 0, 1].map((o) => k.code(owner, o));
    const bad = ['000000', '111111', '222222'].find((c) => !wrong.includes(c))!;
    expect((await k.stepUpRaw(cookie, bad)).statusCode).toBe(400);
    const row = await k.db.platformUser.findUniqueOrThrow({ where: { id: owner.id } });
    expect([row.failedAttempts, row.lockedUntil]).toEqual([0, null]);
    expect((await k.stepUpRaw(cookie, k.code(owner))).statusCode).toBe(200);
  });
});

describe('the mark', () => {
  it('belongs to the session that made it', async () => {
    const first = await k.session(owner);
    const second = await k.session(owner);
    await k.stepUp(owner, first);
    expect(((await me(first)).json() as { stepUpUntil: string | null }).stepUpUntil).not.toBeNull();
    expect(((await me(second)).json() as { stepUpUntil: string | null }).stepUpUntil).toBeNull();
  });

  it('ends after 5 minutes', async () => {
    const cookie = await k.session(owner);
    await k.stepUp(owner, cookie);
    k.advance(5 * MIN - 1000);
    expect(
      ((await me(cookie)).json() as { stepUpUntil: string | null }).stepUpUntil,
    ).not.toBeNull();
    k.advance(2000);
    expect(((await me(cookie)).json() as { stepUpUntil: string | null }).stepUpUntil).toBeNull();
  });

  it('ends with the sign-out', async () => {
    const cookie = await k.session(owner);
    await k.stepUp(owner, cookie);
    await call('POST', '/auth/logout', cookie);
    expect((await me(cookie)).statusCode).toBe(401);
  });
});

describe('failures', () => {
  it('5 wrong codes close the step-up of that session for 5 minutes, never the account', async () => {
    const cookie = await k.session(owner);
    const other = await k.session(owner);
    k.advance(30_000);
    const valid = [-1, 0, 1].map((o) => k.code(owner, o));
    const bad = ['000000', '111111', '222222', '333333'].find((c) => !valid.includes(c))!;
    const codes: number[] = [];
    for (let i = 0; i < 5; i += 1) codes.push((await k.stepUpRaw(cookie, bad)).statusCode);
    expect(codes).toEqual([400, 400, 400, 400, 429]);
    // Even the good code is refused now, ...
    const refused = await k.stepUpRaw(cookie, k.code(owner));
    expect([refused.statusCode, errCode(refused)]).toEqual([429, 'step_up_locked']);
    // ... but the account and its other session are fine, and can do the step-up.
    expect((await me(cookie)).statusCode).toBe(200);
    expect((await k.stepUpRaw(other, k.code(owner))).statusCode).toBe(200);
    k.advance(5 * MIN + 1000);
    expect((await k.stepUpRaw(cookie, k.code(owner))).statusCode).toBe(200);
    const signIn = await k.login({
      email: owner.email,
      password: 'correct horse battery staple',
      code: k.code(owner, 1),
    });
    expect(signIn.statusCode).toBe(200);
  });

  it('a parallel burst cannot exceed the limit', async () => {
    k.advance(60_000); // the sign-in of the test above used the next step
    const cookie = await k.session(owner);
    k.advance(30_000);
    const valid = [-1, 0, 1].map((o) => k.code(owner, o));
    const bad = ['000000', '111111', '222222', '333333'].find((c) => !valid.includes(c))!;
    const results = await Promise.all(Array.from({ length: 12 }, () => k.stepUpRaw(cookie, bad)));
    expect(results.filter((r) => r.statusCode === 400).length).toBeLessThanOrEqual(4);
  });
});

describe('journal', () => {
  it('records the step-up and its failures without the code', async () => {
    const user = await k.user('journal', 'owner');
    const cookie = await k.session(user);
    await k.stepUpRaw(cookie, '000000');
    await k.stepUp(user, cookie);
    const rows = await k.db.auditLog.findMany({
      where: { actor: user.email, action: { in: ['step_up', 'step_up_failed'] } },
      orderBy: { createdAt: 'asc' },
    });
    expect(rows.map((r) => [r.action, r.actorType, r.organizationId])).toEqual([
      ['step_up_failed', 'platform', null],
      ['step_up', 'platform', null],
    ]);
    expect(JSON.stringify(rows)).not.toContain('000000');
  });
});

describe('sensitive routes', () => {
  /** Each needs the step-up; the third column is the role that is not refused before it. */
  const SENSITIVE: [string, 'POST' | 'PATCH', string, 'owner' | 'manager'][] = [
    ['close access', 'POST', '/clients/none/entitlements/none/close', 'owner'],
    ['bulk extension', 'POST', '/entitlements/bulk-extend', 'owner'],
    ['ticket to a cabinet', 'POST', '/clients/none/impersonate', 'owner'],
    ['ticket to a cabinet (manager)', 'POST', '/clients/none/impersonate', 'manager'],
    ['right to a cabinet', 'PATCH', '/users/none/impersonation', 'owner'],
    ['invite a client owner', 'POST', '/clients/none/owner-invitation', 'owner'],
    ['invite a client owner (manager)', 'POST', '/clients/none/owner-invitation', 'manager'],
    ['appoint a client owner', 'POST', '/clients/none/owner', 'owner'],
    ['appoint a client owner (manager)', 'POST', '/clients/none/owner', 'manager'],
    ['publish an APK', 'POST', '/apk/releases', 'owner'],
    ['change an APK rollout', 'PATCH', '/apk/releases/none', 'owner'],
    ['revoke an APK', 'POST', '/apk/releases/none/revoke', 'owner'],
    ['unpair a screen', 'POST', '/screens/none/unpair', 'owner'],
    ['delete a client', 'POST', '/clients/none/delete', 'owner'],
    ['add a team member', 'POST', '/team', 'owner'],
    ['change a team role', 'PATCH', '/team/none/role', 'owner'],
    ['disable a team member', 'POST', '/team/none/disable', 'owner'],
    ['enable a team member', 'POST', '/team/none/enable', 'owner'],
    ['reset a team member', 'POST', '/team/none/reset', 'owner'],
  ];

  it.each(SENSITIVE)(
    '%s: 403 step_up_required, then the body is looked at',
    async (_n, method, url, role) => {
      const user = role === 'owner' ? owner : manager;
      if (role === 'manager') {
        await k.db.platformUser.update({ where: { id: user.id }, data: { canImpersonate: true } });
      }
      const cookie = await k.session(user);
      const upload = url === '/apk/releases';
      const headers: Record<string, string> = upload
        ? { 'content-type': 'application/octet-stream' }
        : {};
      const send = () => call(method, url, cookie, upload ? undefined : {}, headers);
      // The body is not even read: an empty or broken one gives the same answer.
      const before = await send();
      expect([url, before.statusCode, errCode(before)]).toEqual([url, 403, 'step_up_required']);
      await k.stepUp(user, cookie);
      const after = await send();
      expect([url, after.statusCode === 403 && errCode(after) === 'step_up_required']).toEqual([
        url,
        false,
      ]);
    },
  );

  it('a manager is refused by the role of an owner-only action before the step-up matters', async () => {
    const cookie = await k.session(manager);
    await k.stepUp(manager, cookie);
    for (const [method, url] of [
      ['POST', '/clients/none/entitlements/none/close'],
      ['POST', '/entitlements/bulk-extend'],
      ['POST', '/screens/none/unpair'],
      ['POST', '/clients/none/delete'],
      ['POST', '/apk/releases/none/revoke'],
    ] as const) {
      const res = await call(method, url, cookie, {});
      expect([url, res.statusCode, errCode(res)]).toEqual([url, 403, 'forbidden']);
    }
  });
});

describe('idle timeout', () => {
  it('ends a session unused for 45 minutes, and slides while it is used', async () => {
    const cookie = await k.session(owner);
    k.advance(40 * MIN);
    expect((await me(cookie)).statusCode).toBe(200);
    k.advance(40 * MIN);
    expect((await me(cookie)).statusCode).toBe(200);
    k.advance(46 * MIN);
    expect((await me(cookie)).statusCode).toBe(401);
  });

  it('never goes past 8 hours after sign-in, even when it is used all the time', async () => {
    const cookie = await k.session(owner);
    for (let i = 0; i < 15; i += 1) {
      k.advance(30 * MIN);
      expect((await me(cookie)).statusCode).toBe(200);
    }
    k.advance(30 * MIN + 1000);
    expect((await me(cookie)).statusCode).toBe(401);
  });

  it('the stored expiry is the idle deadline, cut at the absolute end', async () => {
    const cookie = await k.session(owner);
    const row = () =>
      k.db.platformSession.findFirstOrThrow({
        where: { userId: owner.id },
        orderBy: { createdAt: 'desc' },
      });
    expect((await row()).expiresAt.getTime()).toBe(k.now() + 45 * MIN);
    k.advance(7 * 3_600_000 + 50 * MIN);
    // Not used for that long, but the clock is checked against the stored value: it has ended.
    expect((await me(cookie)).statusCode).toBe(401);
  });
});

describe('POST /auth/logout-all', () => {
  it('ends every session of the user and only of the user', async () => {
    const user = await k.user('everywhere', 'owner');
    const a = await k.session(user);
    const b = await k.session(user);
    const elsewhere = await k.session(manager);
    await k.stepUp(user, a);
    const res = await call('POST', '/auth/logout-all', a);
    expect(res.statusCode).toBe(204);
    expect(String(res.headers['set-cookie'])).toMatch(/medtablo_platform=;/);
    expect((await me(a)).statusCode).toBe(401);
    expect((await me(b)).statusCode).toBe(401);
    expect((await me(elsewhere)).statusCode).toBe(200);
    const rows = await k.db.auditLog.findMany({
      where: { actor: user.email, action: 'logout_all' },
    });
    expect(rows.map((r) => [r.actorType, r.userId])).toEqual([['platform', user.id]]);
  });

  it('needs a session and the platform Origin', async () => {
    const anonymous = await k.app.inject({
      method: 'POST',
      url: '/api/platform/auth/logout-all',
      headers: { origin: PLATFORM_ORIGIN },
    });
    expect(anonymous.statusCode).toBe(401);
    const cookie = await k.session(owner);
    const foreign = await k.app.inject({
      method: 'POST',
      url: '/api/platform/auth/logout-all',
      headers: { origin: 'https://evil.example', cookie },
    });
    expect(foreign.statusCode).toBe(403);
    expect((await me(cookie)).statusCode).toBe(200);
  });
});

describe('every mutation of the platform', () => {
  /** Mutations that do NOT need a step-up, each with the reason. A new mutation must be added to
   *  the sensitive routes (requireStepUp) or listed here on purpose: this test fails otherwise. */
  const WITHOUT: Record<string, string> = {
    'POST /api/platform/auth/login': 'sign-in itself (password + code)',
    'POST /api/platform/auth/logout': 'ends the own session',
    'POST /api/platform/auth/logout-all': 'ends the own sessions',
    'POST /api/platform/auth/step-up': 'the step-up itself',
    'POST /api/platform/auth/setup/start': 'setup link of the first superadmin (link + own code)',
    'POST /api/platform/auth/setup/complete':
      'setup link of the first superadmin (link + own code)',
    'POST /api/platform/clients': 'owner decision: no step-up yet (ADR 0038, not decided)',
    'PATCH /api/platform/clients/:id/limits': 'owner decision: no step-up yet',
    'POST /api/platform/clients/:id/branches': 'owner decision: no step-up yet',
    'PATCH /api/platform/clients/:id/branches/:branchId': 'owner decision: no step-up yet',
    'DELETE /api/platform/clients/:id/owner-invitation': 'only withdraws an invitation',
    'POST /api/platform/clients/:id/entitlements': 'grant: owner decision, no step-up yet',
    'POST /api/platform/clients/:id/entitlements/:entitlementId/status':
      'status other than closed (closed has its own route): owner decision',
    'POST /api/platform/clients/:id/entitlements/:entitlementId/extend':
      'extension of one access: owner decision, no step-up yet',
    'PATCH /api/platform/clients/:id/branding': 'branding: owner decision, no step-up yet',
    'PUT /api/platform/clients/:id/logo': 'branding: owner decision, no step-up yet',
    'PATCH /api/platform/products/:code': 'catalogue: owner decision, no step-up yet',
    'POST /api/platform/field-schemas':
      'catalogue like products and plans: owner decision, no step-up yet; versioned, reason and expectedVersion (ADR 0049)',
    'PUT /api/platform/field-schemas/:id':
      'catalogue like products and plans (also with confirmWarnings): owner decision, no step-up yet; versioned (ADR 0049)',
    'POST /api/platform/field-schemas/:id/excel-template':
      'saves nothing, only builds the cells of a template (ADR 0049)',
    'POST /api/platform/field-schemas/:id/excel-validate':
      'saves nothing, only checks a parsed matrix (ADR 0049)',
    'POST /api/platform/support/tickets/:id/reply':
      'daily support work, nothing destructive (ADR 0047)',
    'PATCH /api/platform/support/tickets/:id': 'daily support work, status only (ADR 0047)',
    'POST /api/platform/support/tickets/:id/notes': 'internal note, nothing destructive (ADR 0047)',
    'POST /api/platform/settings/test-mail':
      'a letter to the own address of the signed-in owner, nothing is saved (ADR 0048)',
    'POST /api/platform/partner/clients':
      'the daily work of a partner, within its quota (ADR 0050)',
    'POST /api/platform/partner/clients/:id/entitlements':
      'the daily work of a partner, by plan and within its quota (ADR 0050)',
    'POST /api/platform/kb/articles': 'article of the knowledge base, text only (ADR 0047)',
    'PUT /api/platform/kb/articles/:id': 'article of the knowledge base, text only (ADR 0047)',
    'DELETE /api/platform/kb/articles/:id':
      'article of the knowledge base, a removed article is rewritten, no client data (ADR 0047)',
  };
  const MUTATING = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);

  it('either needs the step-up or is in the list of exceptions with a reason', () => {
    const mutations = k.app.platformRouteSteps.filter((r) => MUTATING.has(r.method));
    expect(mutations.length).toBeGreaterThan(15);
    const forgotten = mutations
      .filter((r) => !r.stepUp && !(`${r.method} ${r.url}` in WITHOUT))
      .map((r) => `${r.method} ${r.url}`);
    expect(forgotten).toEqual([]);
    // The list does not rot: every exception is a real route that really has no step-up.
    const actual = new Map(mutations.map((r) => [`${r.method} ${r.url}`, r.stepUp]));
    for (const route of Object.keys(WITHOUT))
      expect([route, actual.get(route)]).toEqual([route, false]);
  });
});

describe('support sessions and "sign out everywhere"', () => {
  it('ends the open support session and the ticket of the person, journalled on both sides', async () => {
    const user = await k.user('support-out', 'owner');
    const cookie = await k.session(user);
    const org = await k.db.organization.create({ data: { name: 'pstep support clinic' } });
    const clinicUser = await k.db.user.create({
      data: {
        organizationId: org.id,
        login: 'pstep-support-owner',
        passwordHash: 'x',
        role: 'owner',
      },
    });
    try {
      const session = await k.db.session.create({
        data: {
          userId: clinicUser.id,
          organizationId: org.id,
          tokenHash: `pstep-${user.id}`,
          expiresAt: new Date(k.now() + 30 * MIN),
          impersonatedBy: user.id,
        },
      });
      await k.db.impersonationTicket.create({
        data: {
          tokenHash: createHash('sha256').update(`pstep-ticket-${user.id}`).digest('hex'),
          platformUserId: user.id,
          organizationId: org.id,
          createdAt: new Date(k.now()),
          expiresAt: new Date(k.now() + 60_000),
        },
      });
      expect((await call('POST', '/auth/logout-all', cookie)).statusCode).toBe(204);
      expect(await k.db.session.count({ where: { id: session.id } })).toBe(0);
      expect(await k.db.impersonationTicket.count({ where: { platformUserId: user.id } })).toBe(0);
      const rows = await k.db.auditLog.findMany({
        where: { OR: [{ organizationId: org.id }, { actor: user.email }] },
      });
      const actions = rows.map((r) => `${r.actorType}:${r.action}`);
      expect(actions).toContain('platform:logout_all');
      expect(actions.some((a) => a === 'platform:impersonation.end')).toBe(true);
      expect(rows.some((r) => r.organizationId === org.id && r.impersonatedBy === user.id)).toBe(
        true,
      );
    } finally {
      await k.db.session.deleteMany({ where: { organizationId: org.id } });
      await k.db.impersonationTicket.deleteMany({ where: { organizationId: org.id } });
      await k.db.user.deleteMany({ where: { organizationId: org.id } });
      await k.db.organization.update({ where: { id: org.id }, data: { deletedAt: new Date() } });
    }
  });
});

describe('step-up failures expire', () => {
  it('failures older than 5 minutes are not counted with new ones', async () => {
    const cookie = await k.session(owner);
    k.advance(30_000);
    const valid = [-1, 0, 1].map((o) => k.code(owner, o));
    const bad = ['000000', '111111', '222222', '333333'].find((c) => !valid.includes(c))!;
    for (let i = 0; i < 4; i += 1) expect((await k.stepUpRaw(cookie, bad)).statusCode).toBe(400);
    k.advance(5 * MIN + 1000);
    // Four old failures are gone: four more are still fine, only the fifth locks.
    const codes: number[] = [];
    for (let i = 0; i < 5; i += 1) codes.push((await k.stepUpRaw(cookie, bad)).statusCode);
    expect(codes).toEqual([400, 400, 400, 400, 429]);
  });
});
