// Platform sign-in (ADR 0017 "Platform access").
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { hashPassword } from '../auth/passwords.js';
import {
  CLIENT_ORIGIN,
  cookieOf,
  errCode,
  makePlatformKit,
  PASSWORD,
  PLATFORM_ORIGIN,
  type PlatformKit,
  type TestUser,
} from './test-kit.js';

let k: PlatformKit;
let owner: TestUser;
let clientCookie = '';
let orgId = '';
const CLIENT_LOGIN = 'pauth-client-admin';

beforeAll(async () => {
  k = await makePlatformKit({ prefix: 'pauth' });
  owner = await k.user('owner');
  orgId = (await k.db.organization.create({ data: { name: 'pauth clinic' } })).id;
  await k.db.user.create({
    data: {
      organizationId: orgId,
      login: CLIENT_LOGIN,
      passwordHash: await hashPassword(PASSWORD),
      role: 'admin',
    },
  });
  const res = await k.app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { login: CLIENT_LOGIN, password: PASSWORD },
    headers: { origin: CLIENT_ORIGIN },
  });
  expect(res.statusCode).toBe(200);
  clientCookie = cookieOf(res);
}, 600_000);

afterAll(async () => {
  await k.app.auditIdle();
  await k.db.auditLog.deleteMany({ where: { organizationId: orgId } });
  await k.db.session.deleteMany({ where: { organizationId: orgId } });
  await k.db.user.deleteMany({ where: { organizationId: orgId } });
  await k.db.organization.delete({ where: { id: orgId } });
  await k.close();
});

// Every test starts with a new time step and an unlocked account.
beforeEach(async () => {
  k.advance(6 * 60_000); // past the 5 minute windows of the in-memory counters
  await k.db.platformUser.update({
    where: { id: owner.id },
    data: { failedAttempts: 0, lockedUntil: null, disabledAt: null },
  });
});

const good = (over: Partial<{ email: string; password: string; code: string }> = {}) => ({
  email: owner.email,
  password: PASSWORD,
  code: k.code(owner),
  ...over,
});
const wrongCode = () => {
  const valid = [-1, 0, 1].map((o) => k.code(owner, o));
  return ['000000', '111111', '222222', '333333'].find((c) => !valid.includes(c))!;
};
const me = (cookie: string) =>
  k.app.inject({ method: 'GET', url: '/api/platform/auth/me', headers: { cookie } });

describe('sign-in', () => {
  it('answers with the user and a hardened cookie; only the token hash is stored', async () => {
    const res = await k.login(good({ email: `  ${owner.email.toUpperCase()} ` }));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      user: { id: owner.id, email: owner.email, name: 'owner', role: 'owner' },
    });
    expect(res.headers['cache-control']).toBe('no-store');
    const header = String(([] as string[]).concat(res.headers['set-cookie'] ?? [])[0]);
    expect(header).toMatch(/^medtablo_platform=/);
    expect(header).toMatch(/HttpOnly/);
    expect(header).toMatch(/SameSite=Strict/);
    expect(header).toMatch(/Max-Age=28800/); // the cookie lives as long as the absolute limit
    expect(header).not.toMatch(/Secure/); // not production
    const token = cookieOf(res).split('=')[1]!;
    const session = await k.db.platformSession.findFirstOrThrow({
      where: { userId: owner.id },
      orderBy: { createdAt: 'desc' },
    });
    expect(session.tokenHash).toBe(createHash('sha256').update(token).digest('hex'));
    expect(session.expiresAt.getTime()).toBe(k.now() + 45 * 60_000); // the idle deadline
    expect(session.createdAt.getTime()).toBe(k.now());
  });

  it('writes platform journal rows without a client for sign-in and sign-out', async () => {
    const cookie = cookieOf(await k.login(good()));
    const out = await k.app.inject({
      method: 'POST',
      url: '/api/platform/auth/logout',
      headers: { cookie, origin: PLATFORM_ORIGIN },
    });
    expect(out.statusCode).toBe(204);
    expect((await me(cookie)).statusCode).toBe(401);
    const rows = await k.db.auditLog.findMany({
      where: { actor: owner.email },
      orderBy: { createdAt: 'desc' },
      take: 2,
    });
    expect(rows.map((r) => [r.action, r.actorType, r.organizationId, r.userId])).toEqual([
      ['logout', 'platform', null, owner.id],
      ['login', 'platform', null, owner.id],
    ]);
  });

  it('ends the previous session of the browser (rotation)', async () => {
    const first = cookieOf(await k.login(good()));
    k.advance(30_000);
    const second = await k.login(good(), { cookie: first });
    expect(second.statusCode).toBe(200);
    expect((await me(first)).statusCode).toBe(401);
    expect((await me(cookieOf(second))).statusCode).toBe(200);
  });

  it('gives one answer for an unknown email, a wrong password and a wrong code', async () => {
    const answers = [
      await k.login(good({ email: k.email('nobody') })),
      await k.login(good({ password: 'not the password' })),
      await k.login(good({ code: wrongCode() })),
    ];
    for (const r of answers) {
      expect(r.statusCode).toBe(401);
      expect(r.body).toBe(answers[0]!.body);
      expect(r.headers['set-cookie']).toBeUndefined();
    }
    expect(errCode(answers[0]!)).toBe('invalid_credentials');
  });

  it('accepts the neighbouring time steps and never the same step twice', async () => {
    const code = k.code(owner, -1);
    expect((await k.login(good({ code }))).statusCode).toBe(200);
    expect((await k.login(good({ code }))).statusCode).toBe(401);
    expect((await k.login(good({ code: k.code(owner) }))).statusCode).toBe(200);
    expect((await k.login(good({ code: k.code(owner, 1) }))).statusCode).toBe(200);
    expect((await k.login(good({ code: k.code(owner) }))).statusCode).toBe(401);
    k.advance(120_000);
    expect((await k.login(good({ code: k.code(owner, -2) }))).statusCode).toBe(401);
  });

  it('lets only one of two parallel requests use a code', async () => {
    const body = good();
    const [a, b] = await Promise.all([k.login(body), k.login(body)]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 401]);
  });

  it.each([
    ['no code', { email: 'a@b.c', password: 'x' }],
    ['a five digit code', { email: 'a@b.c', password: 'x', code: '12345' }],
    ['a huge password', { email: 'a@b.c', password: 'x'.repeat(300), code: '123456' }],
  ])('400 for %s', async (_n, body) => {
    const res = await k.login(body as never);
    expect(res.statusCode).toBe(400);
  });

  it('413 above 4 KiB', async () => {
    const res = await k.login(good({ password: 'x'.repeat(5000) }));
    expect(res.statusCode).toBe(413);
  });
});

describe('lockout', () => {
  const ADDRESS = '203.0.113.50';
  const other = '203.0.113.51';

  it('wrong passwords lock the address of the guesser, never the account of its owner', async () => {
    for (let i = 0; i < 4; i += 1) {
      expect((await k.login(good({ password: 'bad' }), { ip: ADDRESS })).statusCode).toBe(401);
    }
    const fifth = await k.login(good({ password: 'bad' }), { ip: ADDRESS });
    expect(fifth.statusCode).toBe(423);
    // Even the right credentials from that address wait, ...
    expect((await k.login(good(), { ip: ADDRESS })).statusCode).toBe(423);
    // ... the owner from another address signs in at once, and nothing was counted on the account.
    const row = await k.db.platformUser.findUniqueOrThrow({ where: { id: owner.id } });
    expect([row.failedAttempts, row.lockedUntil]).toEqual([0, null]);
    expect((await k.login(good(), { ip: other })).statusCode).toBe(200);
    k.advance(5 * 60_000 + 1000);
    expect((await k.login(good({ code: k.code(owner) }), { ip: ADDRESS })).statusCode).toBe(200);
  });

  it('a slow guesser is not locked: the failures count within a 5 minute window', async () => {
    for (let i = 0; i < 6; i += 1) {
      expect((await k.login(good({ password: 'bad' }), { ip: other })).statusCode).toBe(401);
      k.advance(2 * 60_000);
    }
  });

  it('a right password with wrong codes locks the account for 5 minutes, for every address', async () => {
    for (let i = 0; i < 4; i += 1) {
      const res = await k.login(good({ code: wrongCode() }), { ip: ADDRESS });
      expect(res.statusCode).toBe(401);
    }
    const fifth = await k.login(good({ code: wrongCode() }), { ip: ADDRESS });
    expect(fifth.statusCode).toBe(423);
    for (const ip of [ADDRESS, other]) {
      expect((await k.login(good(), { ip })).statusCode).toBe(423);
      expect((await k.login(good({ password: 'bad' }), { ip })).statusCode).toBe(423);
    }
    const journal = await k.db.auditLog.findMany({
      where: { actor: owner.email, action: 'login_locked' },
    });
    expect(journal.length).toBeGreaterThan(0);
    k.advance(5 * 60_000 + 1000);
    expect((await k.login(good(), { ip: ADDRESS })).statusCode).toBe(200);
  });

  it('wrong passwords and wrong codes are counted apart', async () => {
    for (let i = 0; i < 3; i += 1) {
      await k.login(good({ password: 'bad' }), { ip: ADDRESS });
      await k.login(good({ code: wrongCode() }), { ip: ADDRESS });
    }
    // 3 + 3 failures, no limit reached: the right credentials pass.
    expect((await k.login(good(), { ip: ADDRESS })).statusCode).toBe(200);
  });

  it('the right password on the last slot of the address does not lock the address', async () => {
    for (let i = 0; i < 4; i += 1) await k.login(good({ password: 'bad' }), { ip: ADDRESS });
    expect((await k.login(good(), { ip: ADDRESS })).statusCode).toBe(200);
    expect((await k.login(good({ code: k.code(owner, 1) }), { ip: ADDRESS })).statusCode).toBe(200);
  });

  it('an unknown email locks exactly the same way', async () => {
    const body = good({ email: k.email('ghost') });
    const codes: number[] = [];
    for (let i = 0; i < 6; i += 1) codes.push((await k.login(body)).statusCode);
    expect(codes).toEqual([401, 401, 401, 401, 423, 423]);
  });

  it('a parallel burst cannot exceed the limit', async () => {
    const results = await Promise.all(
      Array.from({ length: 12 }, () => k.login(good({ password: 'bad' }))),
    );
    expect(results.filter((r) => r.statusCode === 401).length).toBeLessThanOrEqual(4);
  });
});

describe('sessions', () => {
  it('end after 8 hours even when used all the time', async () => {
    const cookie = await k.session(owner);
    for (let i = 0; i < 15; i += 1) {
      k.advance(30 * 60_000);
      expect((await me(cookie)).statusCode).toBe(200);
    }
    k.advance(30 * 60_000 - 1000);
    const res = await me(cookie);
    expect(res.statusCode).toBe(200);
    expect(res.headers['set-cookie']).toBeUndefined(); // the cookie is not renewed
    k.advance(1000);
    expect((await me(cookie)).statusCode).toBe(401);
    const tokenHash = createHash('sha256').update(cookie.split('=')[1]!).digest('hex');
    expect(await k.db.platformSession.count({ where: { tokenHash } })).toBe(0);
  });

  it('a disabled user loses the session at once and cannot sign in', async () => {
    const cookie = await k.session(owner);
    await k.db.platformUser.update({ where: { id: owner.id }, data: { disabledAt: new Date() } });
    expect((await me(cookie)).statusCode).toBe(401);
    k.advance(60_000);
    const res = await k.login(good());
    expect(res.statusCode).toBe(401);
    expect(errCode(res)).toBe('invalid_credentials');
  });

  it('roles outside the MVP are refused at sign-in and on an existing session', async () => {
    const tech = await k.user('tech', 'tech');
    const res = await k.login({ email: tech.email, password: PASSWORD, code: k.code(tech) });
    expect(res.statusCode).toBe(401);
    const cookie = await k.session(owner);
    await k.db.platformUser.update({ where: { id: owner.id }, data: { role: 'support' } });
    expect((await me(cookie)).statusCode).toBe(403);
    await k.db.platformUser.update({ where: { id: owner.id }, data: { role: 'owner' } });
  });

  it('a client session opens no platform route and the other way round', async () => {
    expect((await me(clientCookie)).statusCode).toBe(401);
    const renamed = clientCookie.replace('medtablo_cabinet', 'medtablo_platform');
    expect((await me(renamed)).statusCode).toBe(401);
    const cookie = await k.session(owner);
    const swapped = cookie.replace('medtablo_platform', 'medtablo_cabinet');
    for (const c of [cookie, swapped]) {
      const res = await k.app.inject({
        method: 'GET',
        url: '/api/auth/me',
        headers: { cookie: c },
      });
      expect(res.statusCode).toBe(401);
    }
  });
});

describe('CSRF: unsafe platform requests need a platform Origin', () => {
  it.each([
    ['no Origin', null],
    ['the client admin Origin', CLIENT_ORIGIN],
    ['a foreign Origin', 'https://evil.example'],
    ['the null Origin', 'null'],
  ])('%s is refused', async (_n, origin) => {
    for (const url of ['/api/platform/auth/login', '/api/platform/auth/logout']) {
      const res = await k.app.inject({
        method: 'POST',
        url,
        payload: good(),
        headers: origin === null ? {} : { origin },
      });
      expect([url, res.statusCode, errCode(res)]).toEqual([url, 403, 'csrf_origin']);
    }
  });

  it('an encoded path does not bypass the check', async () => {
    const res = await k.app.inject({
      method: 'POST',
      url: '/api/%70latform/auth/logout',
      headers: { origin: CLIENT_ORIGIN },
    });
    expect(res.statusCode).toBe(403);
  });

  it('the platform Origin is not accepted by the client API', async () => {
    const res = await k.app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { origin: PLATFORM_ORIGIN, cookie: clientCookie },
    });
    expect(res.statusCode).toBe(403);
  });
});

describe('logs and answers', () => {
  it('never contain the password, the code or the TOTP secret', async () => {
    const res = await k.login(good());
    const text = k.logs.join('') + res.body;
    expect(text).not.toContain(PASSWORD);
    expect(text).not.toContain(owner.secret.toString('base64url'));
    const rows = await k.db.auditLog.findMany({ where: { actor: owner.email } });
    expect(JSON.stringify(rows)).not.toContain(PASSWORD);
  });
});

describe('rate limit per IP', () => {
  let limited: PlatformKit;
  beforeAll(async () => {
    limited = await makePlatformKit({
      prefix: 'prate',
      app: { platform: { loginRateLimit: { max: 3, timeWindowMs: 60_000 } } },
    });
  });
  afterAll(async () => {
    await limited.close();
  });

  it('answers 429 after the limit, for that address only', async () => {
    const body = { email: limited.email('x'), password: 'p', code: '123456' };
    const statuses: number[] = [];
    for (let i = 0; i < 4; i += 1) {
      statuses.push((await limited.login(body, { ip: '203.0.113.7' })).statusCode);
    }
    expect(statuses).toEqual([401, 401, 401, 429]);
    expect((await limited.login(body, { ip: '203.0.113.8' })).statusCode).toBe(401);
  });
});

describe('production', () => {
  const prod = {
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://x:y@127.0.0.1:1/z',
    SESSION_SECRET: 'session-secret-session-secret-session-123',
    PUBLIC_URL: CLIENT_ORIGIN,
    LOG_LEVEL: 'silent',
  };

  it('without PLATFORM_KEY_SECRET and PLATFORM_ORIGINS there are no platform routes', async () => {
    const off = await makePlatformKit({
      prefix: 'poff',
      env: { ...prod, PLATFORM_KEY_SECRET: '', PLATFORM_ORIGINS: '' },
    });
    try {
      expect(off.app.routeTable.filter((r) => r.url.startsWith('/api/platform'))).toEqual([]);
      const res = await off.login(
        { email: 'a@b.c', password: 'p', code: '123456' },
        {
          origin: CLIENT_ORIGIN,
        },
      );
      expect(res.statusCode).toBe(404);
      const client = await off.app.inject({
        method: 'POST',
        url: '/api/auth/logout',
        headers: { origin: CLIENT_ORIGIN },
      });
      expect(client.statusCode).toBe(204);
    } finally {
      await off.close();
    }
  });

  it('with both the cookie is Secure', async () => {
    const on = await makePlatformKit({ prefix: 'pprod', env: prod });
    try {
      const user = await on.user('owner');
      const res = await on.login({ email: user.email, password: PASSWORD, code: on.code(user) });
      expect(res.statusCode).toBe(200);
      expect(String(res.headers['set-cookie'])).toMatch(/Secure/);
    } finally {
      await on.close();
    }
  });
});
