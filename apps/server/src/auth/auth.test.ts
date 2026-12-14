import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type BuildAppOptions } from '../app.js';
import { loadConfig } from '../config.js';
import { createPrisma } from '../db.js';
import { hashPassword } from './passwords.js';
import { hashToken } from './service.js';
import { guard, type AuthEvent } from './index.js';
import { tenantDb } from './index.js';

const ORIGIN = 'https://admin.example.org';
const PASSWORD = 'correct horse battery staple';
const db = createPrisma();
const ids = { org: '', admin: '', editor: '', viewer: '', other: '' };
const extraOrgIds: string[] = [];
const LOGINS = {
  admin: 'auth-test-admin',
  editor: 'auth-test-editor',
  viewer: 'auth-test-viewer',
};

let app: FastifyInstance | undefined;
const events: AuthEvent[] = [];

async function make(over: Partial<BuildAppOptions> = {}, nodeEnv: 'test' | 'production' = 'test') {
  const config = loadConfig({
    NODE_ENV: nodeEnv,
    LOG_LEVEL: 'silent',
    CORS_ORIGINS: ORIGIN,
    ...(nodeEnv === 'production'
      ? { DATABASE_URL: 'x', SESSION_SECRET: 'x'.repeat(32), PUBLIC_URL: ORIGIN }
      : {}),
  });
  app = await buildApp({
    config,
    db,
    checkDb: async () => {},
    auth: {
      loginRateLimit: { max: 1000, timeWindowMs: 60_000 },
      authRateLimit: { max: 1000, timeWindowMs: 60_000 },
      onEvent: (e) => void events.push(e),
      ...over.auth,
    },
    ...(over.checkDb ? { checkDb: over.checkDb } : {}),
  });
  app.get('/api/_t/any', { onRequest: guard() }, async (req) => ({
    org: req.auth!.user.organizationId,
    users: await tenantDb(req, db).user.count(),
  }));
  app.get('/api/_t/editor', { onRequest: guard('admin', 'editor') }, async () => ({
    ok: true,
  }));
  app.get('/api/_t/admin', { onRequest: guard('admin') }, async () => ({ ok: true }));
  return app;
}

const post = (a: FastifyInstance, url: string, payload?: unknown, headers = {}) =>
  a.inject({
    method: 'POST',
    url,
    payload: payload as object,
    headers: { origin: ORIGIN, ...headers },
  });
const login = (a: FastifyInstance, l: string, password = PASSWORD) =>
  post(a, '/api/auth/login', { login: l, password });
const cookieOf = (res: { headers: Record<string, unknown> }) => {
  const raw = ([] as string[]).concat(res.headers['set-cookie'] as string | string[]);
  return raw[0]!.split(';')[0]!;
};
const setCookieOf = (res: { headers: Record<string, unknown> }) =>
  ([] as string[]).concat(res.headers['set-cookie'] as string | string[])[0]!;

beforeAll(async () => {
  // Warm-up: first Fastify start is slow on /mnt/<drive>.
  await (await make()).close();
  const org = await db.organization.create({ data: { name: 'Auth test clinic' } });
  const other = await db.organization.create({ data: { name: 'Auth test other clinic' } });
  ids.org = org.id;
  ids.other = other.id;
  const passwordHash = await hashPassword(PASSWORD);
  for (const role of ['admin', 'editor', 'viewer'] as const) {
    const u = await db.user.create({
      data: { organizationId: org.id, login: LOGINS[role], passwordHash, role, name: role },
    });
    ids[role] = u.id;
  }
  await db.user.create({
    data: { organizationId: other.id, login: 'auth-test-other', passwordHash, role: 'admin' },
  });
}, 600_000);

afterEach(async () => {
  await app?.close();
  app = undefined;
  events.length = 0;
  await db.user.updateMany({
    where: { organizationId: ids.org },
    data: { failedAttempts: 0, lockedUntil: null },
  });
});

afterAll(async () => {
  const all = [ids.org, ids.other, ...extraOrgIds];
  await db.auditLog.deleteMany({ where: { organizationId: { in: all } } });
  await db.session.deleteMany({ where: { organizationId: { in: all } } });
  await db.user.deleteMany({ where: { organizationId: { in: all } } });
  await db.organization.deleteMany({ where: { id: { in: all } } });
  await db.$disconnect();
});

describe('POST /api/auth/login', () => {
  it('signs in and sets a HttpOnly, SameSite=Strict, Path=/api cookie (no Secure outside production)', async () => {
    const a = await make();
    const res = await login(a, LOGINS.admin);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      user: { id: ids.admin, login: LOGINS.admin, name: 'admin', role: 'admin' },
    });
    const sc = setCookieOf(res);
    expect(sc).toMatch(/^medtablo_cabinet=[A-Za-z0-9_-]{43};/);
    expect(sc).toContain('HttpOnly');
    expect(sc).toContain('SameSite=Strict');
    expect(sc).toContain('Path=/api;');
    expect(sc).toContain('Max-Age=43200');
    expect(sc).not.toContain('Secure');
    expect(events.map((e) => e.type)).toEqual(['login_success']);
  });

  it('sets Secure in production', async () => {
    const a = await make({}, 'production');
    const res = await login(a, LOGINS.admin);
    expect(res.statusCode).toBe(200);
    expect(setCookieOf(res)).toContain('Secure');
  });

  it('normalises the login to lower case and trims it', async () => {
    const a = await make();
    const res = await login(a, `  ${LOGINS.admin.toUpperCase()} `);
    expect(res.statusCode).toBe(200);
  });

  it('stores only a hash of the token and never leaks the password or hash', async () => {
    const a = await make();
    const res = await login(a, LOGINS.admin);
    const token = cookieOf(res).split('=')[1]!;
    const sessions = await db.session.findMany({ where: { userId: ids.admin } });
    expect(sessions.length).toBeGreaterThan(0);
    expect(sessions.some((s) => s.tokenHash === token)).toBe(false);
    expect(token).not.toContain(PASSWORD);
    const me = await a.inject({ url: '/api/auth/me', headers: { cookie: cookieOf(res) } });
    for (const out of [res.body, me.body, JSON.stringify(res.headers)]) {
      expect(out).not.toContain(PASSWORD);
      expect(out.toLowerCase()).not.toContain('passwordhash');
      expect(out).not.toContain('argon2');
    }
  });

  it('answers wrong password and unknown login identically (401)', async () => {
    const a = await make();
    const wrong = await login(a, LOGINS.admin, 'nope');
    const unknown = await login(a, 'auth-test-nobody', 'nope');
    expect(wrong.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
    expect(wrong.json()).toEqual(unknown.json());
    expect(wrong.headers['set-cookie']).toBeUndefined();
  });

  it('validates the body (400)', async () => {
    const a = await make();
    expect((await post(a, '/api/auth/login', { login: '' })).statusCode).toBe(400);
  });

  it('rejects an over-long login (> 128) or password (> 256) with 400, before any lookup', async () => {
    const a = await make();
    const long = await post(a, '/api/auth/login', { login: 'a'.repeat(129), password: 'x' });
    expect(long.statusCode).toBe(400);
    const longPw = await post(a, '/api/auth/login', {
      login: LOGINS.admin,
      password: 'x'.repeat(257),
    });
    expect(longPw.statusCode).toBe(400);
    const edge = await post(a, '/api/auth/login', {
      login: 'a'.repeat(128),
      password: 'x'.repeat(256),
    });
    expect(edge.statusCode).toBe(401);
    expect(events.length).toBe(1);
  });

  it('refuses sign-in for a soft-deleted organization and kills its existing sessions', async () => {
    const org = await db.organization.create({ data: { name: 'Auth test deleted clinic' } });
    extraOrgIds.push(org.id);
    await db.user.create({
      data: {
        organizationId: org.id,
        login: 'auth-test-deleted',
        passwordHash: await hashPassword(PASSWORD),
        role: 'admin',
      },
    });
    const a = await make();
    const res = await login(a, 'auth-test-deleted');
    expect(res.statusCode).toBe(200);
    const cookie = cookieOf(res);
    expect((await a.inject({ url: '/api/auth/me', headers: { cookie } })).statusCode).toBe(200);

    await db.organization.update({ where: { id: org.id }, data: { deletedAt: new Date() } });
    expect((await a.inject({ url: '/api/auth/me', headers: { cookie } })).statusCode).toBe(401);
    const again = await login(a, 'auth-test-deleted');
    expect(again.statusCode).toBe(401);
    expect(again.headers['set-cookie']).toBeUndefined();
  });
});

describe('lockout', () => {
  it('locks after 5 failures with 423, even with the right password, without revealing more', async () => {
    const a = await make();
    for (let i = 0; i < 4; i++) {
      expect((await login(a, LOGINS.editor, 'bad')).statusCode).toBe(401);
    }
    const fifth = await login(a, LOGINS.editor, 'bad');
    expect(fifth.statusCode).toBe(423);
    const correct = await login(a, LOGINS.editor);
    expect(correct.statusCode).toBe(423);
    expect(correct.json()).toEqual(fifth.json());
    const u = await db.user.findUniqueOrThrow({ where: { id: ids.editor } });
    expect(u.lockedUntil!.getTime()).toBeGreaterThan(Date.now() + 4 * 60_000);
    expect(u.lockedUntil!.getTime()).toBeLessThanOrEqual(Date.now() + 5 * 60_000);
    expect(events.filter((e) => e.type === 'login_locked').length).toBe(2);
  });

  it('unknown logins get the same lockout, so 423 does not reveal that an account exists', async () => {
    const a = await make();
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) codes.push((await login(a, 'auth-test-ghost', 'bad')).statusCode);
    expect(codes).toEqual([401, 401, 401, 401, 423, 423]);
  });

  it('unlocks after the lock time passes and counts from zero again', async () => {
    const a = await make();
    for (let i = 0; i < 5; i++) await login(a, LOGINS.editor, 'bad');
    await db.user.update({
      where: { id: ids.editor },
      data: { lockedUntil: new Date(Date.now() - 1000) },
    });
    // One more failure after expiry is a first failure, not an instant re-lock.
    expect((await login(a, LOGINS.editor, 'bad')).statusCode).toBe(401);
    expect((await db.user.findUniqueOrThrow({ where: { id: ids.editor } })).failedAttempts).toBe(1);
    expect((await login(a, LOGINS.editor)).statusCode).toBe(200);
  });

  it('resets the counter after a successful sign-in', async () => {
    const a = await make();
    for (let i = 0; i < 3; i++) await login(a, LOGINS.viewer, 'bad');
    expect((await db.user.findUniqueOrThrow({ where: { id: ids.viewer } })).failedAttempts).toBe(3);
    expect((await login(a, LOGINS.viewer)).statusCode).toBe(200);
    const u = await db.user.findUniqueOrThrow({ where: { id: ids.viewer } });
    expect(u.failedAttempts).toBe(0);
    expect(u.lockedUntil).toBeNull();
    // 4 more failures are still not enough to lock.
    for (let i = 0; i < 4; i++) expect((await login(a, LOGINS.viewer, 'bad')).statusCode).toBe(401);
  });
});

describe('lockout under concurrency', () => {
  it('50 parallel wrong passwords: at most 5 answer 401, the rest 423, never 200', async () => {
    const a = await make();
    const res = await Promise.all(Array.from({ length: 50 }, () => login(a, LOGINS.editor, 'bad')));
    const codes = res.map((r) => r.statusCode);
    expect(codes.filter((c) => c === 401).length).toBeLessThanOrEqual(5);
    expect(codes.filter((c) => c === 401 || c === 423).length).toBe(50);
    expect(codes.filter((c) => c === 423).length).toBeGreaterThanOrEqual(45);
    const u = await db.user.findUniqueOrThrow({ where: { id: ids.editor } });
    expect(u.failedAttempts).toBe(5);
    expect(u.lockedUntil).not.toBeNull();
  });

  it('a parallel batch containing the right password cannot get past an existing lock', async () => {
    const a = await make();
    for (let i = 0; i < 5; i++) await login(a, LOGINS.editor, 'bad');
    const batch = await Promise.all([
      ...Array.from({ length: 10 }, () => login(a, LOGINS.editor, 'bad')),
      ...Array.from({ length: 5 }, () => login(a, LOGINS.editor)),
    ]);
    expect(batch.map((r) => r.statusCode)).toEqual(Array(15).fill(423));
    expect(batch.some((r) => r.headers['set-cookie'])).toBe(false);
  });

  it('a right password racing a wrong-password burst never yields more than 5 attempts in total', async () => {
    const a = await make();
    const batch = await Promise.all([
      ...Array.from({ length: 30 }, () => login(a, LOGINS.viewer, 'bad')),
      login(a, LOGINS.viewer),
    ]);
    const codes = batch.map((r) => r.statusCode);
    expect(codes.filter((c) => c === 401).length).toBeLessThanOrEqual(5);
    expect(codes.filter((c) => c === 200).length).toBeLessThanOrEqual(1);
  });

  it('unknown logins are limited under concurrency as well', async () => {
    const a = await make();
    const res = await Promise.all(
      Array.from({ length: 30 }, () => login(a, 'auth-test-ghost-par', 'bad')),
    );
    const codes = res.map((r) => r.statusCode);
    expect(codes.filter((c) => c === 401).length).toBeLessThanOrEqual(5);
    expect(codes.filter((c) => c === 423).length).toBeGreaterThanOrEqual(25);
  });

  it('locking one user does not affect another', async () => {
    const a = await make();
    for (let i = 0; i < 5; i++) await login(a, LOGINS.editor, 'bad');
    expect((await login(a, LOGINS.editor)).statusCode).toBe(423);
    expect((await login(a, LOGINS.admin)).statusCode).toBe(200);
    expect((await login(a, LOGINS.viewer, 'bad')).statusCode).toBe(401);
  });
});

describe('globally unique login', () => {
  it('refuses the same login in another organization', async () => {
    await expect(
      db.user.create({
        data: { organizationId: ids.other, login: LOGINS.admin, passwordHash: 'x', role: 'viewer' },
      }),
    ).rejects.toThrow();
    expect(await db.user.count({ where: { login: LOGINS.admin } })).toBe(1);
  });
});

describe('sessions', () => {
  it('GET /me returns the user; logout invalidates the cookie', async () => {
    const a = await make();
    const cookie = cookieOf(await login(a, LOGINS.editor));
    const me = await a.inject({ url: '/api/auth/me', headers: { cookie } });
    expect(me.statusCode).toBe(200);
    expect(me.json().user).toMatchObject({ login: LOGINS.editor, role: 'editor' });

    const out = await post(a, '/api/auth/logout', undefined, { cookie });
    expect(out.statusCode).toBe(204);
    expect(setCookieOf(out)).toMatch(/medtablo_cabinet=;/);
    expect(events.at(-1)?.type).toBe('logout');

    const again = await a.inject({ url: '/api/auth/me', headers: { cookie } });
    expect(again.statusCode).toBe(401);
  });

  it('logout without a cookie or with an unknown token is a quiet 204 and clears the cookie', async () => {
    const a = await make();
    const none = await post(a, '/api/auth/logout');
    expect(none.statusCode).toBe(204);
    expect(setCookieOf(none)).toMatch(/medtablo_cabinet=;/);
    const bad = await post(a, '/api/auth/logout', undefined, { cookie: 'medtablo_cabinet=zzz' });
    expect(bad.statusCode).toBe(204);
    expect(events.length).toBe(0);
  });

  it('clears the cookie with Secure in production', async () => {
    const a = await make({}, 'production');
    const cookie = cookieOf(await login(a, LOGINS.admin));
    const out = await post(a, '/api/auth/logout', undefined, { cookie });
    expect(out.statusCode).toBe(204);
    const sc = setCookieOf(out);
    expect(sc).toMatch(/medtablo_cabinet=;/);
    expect(sc).toContain('Secure');
    expect(sc).toContain('HttpOnly');
  });

  it('a role change after sign-in applies on the very next request', async () => {
    const a = await make();
    const cookie = cookieOf(await login(a, LOGINS.editor));
    const ok = await a.inject({ url: '/api/_t/editor', headers: { cookie } });
    expect(ok.statusCode).toBe(200);
    await db.user.update({ where: { id: ids.editor }, data: { role: 'viewer' } });
    try {
      const denied = await a.inject({ url: '/api/_t/editor', headers: { cookie } });
      expect(denied.statusCode).toBe(403);
    } finally {
      await db.user.update({ where: { id: ids.editor }, data: { role: 'editor' } });
    }
  });

  it('GET /me without a cookie is 401', async () => {
    const a = await make();
    expect((await a.inject('/api/auth/me')).statusCode).toBe(401);
    const bad = await a.inject({
      url: '/api/auth/me',
      headers: { cookie: 'medtablo_cabinet=zzz' },
    });
    expect(bad.statusCode).toBe(401);
  });

  it('an expired session is 401 and is deleted', async () => {
    const a = await make();
    const cookie = cookieOf(await login(a, LOGINS.admin));
    const tokenHash = hashToken(cookie.split('=')[1]!);
    await db.session.update({
      where: { tokenHash },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect((await a.inject({ url: '/api/auth/me', headers: { cookie } })).statusCode).toBe(401);
    expect(await db.session.count({ where: { tokenHash } })).toBe(0);
  });

  it('renews a session that is past half its lifetime and re-issues the cookie', async () => {
    const a = await make();
    const cookie = cookieOf(await login(a, LOGINS.admin));
    const tokenHash = hashToken(cookie.split('=')[1]!);
    await db.session.update({
      where: { tokenHash },
      data: { expiresAt: new Date(Date.now() + 60_000) },
    });
    const me = await a.inject({ url: '/api/auth/me', headers: { cookie } });
    expect(me.statusCode).toBe(200);
    expect(setCookieOf(me)).toContain('Max-Age=43200');
    const s = await db.session.findUniqueOrThrow({ where: { tokenHash } });
    expect(s.expiresAt.getTime()).toBeGreaterThan(Date.now() + 11 * 3600_000);
  });

  it('purges expired sessions of any organization on startup', async () => {
    await db.session.create({
      data: {
        organizationId: ids.other,
        userId: (await db.user.findFirstOrThrow({ where: { organizationId: ids.other } })).id,
        tokenHash: 'stale-token-hash',
        expiresAt: new Date(Date.now() - 1000),
      },
    });
    await make();
    await new Promise((r) => setTimeout(r, 500));
    expect(await db.session.count({ where: { tokenHash: 'stale-token-hash' } })).toBe(0);
  });

  it('scopes data to the user organization', async () => {
    const a = await make();
    const cookie = cookieOf(await login(a, LOGINS.admin));
    const res = await a.inject({ url: '/api/_t/any', headers: { cookie } });
    expect(res.json()).toEqual({ org: ids.org, users: 3 });
  });
});

describe('roles', () => {
  it('viewer is forbidden where editor/admin are allowed; editor cannot do admin-only', async () => {
    const a = await make();
    const cookies = {
      admin: cookieOf(await login(a, LOGINS.admin)),
      editor: cookieOf(await login(a, LOGINS.editor)),
      viewer: cookieOf(await login(a, LOGINS.viewer)),
    };
    const status = async (url: string, who: keyof typeof cookies | null) =>
      (await a.inject({ url, headers: who ? { cookie: cookies[who] } : {} })).statusCode;
    expect(await status('/api/_t/editor', 'admin')).toBe(200);
    expect(await status('/api/_t/editor', 'editor')).toBe(200);
    expect(await status('/api/_t/editor', 'viewer')).toBe(403);
    expect(await status('/api/_t/admin', 'admin')).toBe(200);
    expect(await status('/api/_t/admin', 'editor')).toBe(403);
    expect(await status('/api/_t/admin', 'viewer')).toBe(403);
    expect(await status('/api/_t/admin', null)).toBe(401);
  });
});

describe('rate limit', () => {
  it('limits the login endpoint per IP (429) in the uniform error format', async () => {
    const a = await make({
      auth: { loginRateLimit: { max: 3, timeWindowMs: 60_000 } },
    });
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) codes.push((await login(a, 'auth-test-ghost', 'x')).statusCode);
    expect(codes).toEqual([401, 401, 401, 429, 429]);
    const res = await login(a, 'auth-test-ghost', 'x');
    expect(res.json().error.code).toBe('too_many_requests');
    expect(res.headers['retry-after']).toBeDefined();
  });

  it('limits all /api/auth/* routes', async () => {
    const a = await make({ auth: { authRateLimit: { max: 2, timeWindowMs: 60_000 } } });
    const codes: number[] = [];
    for (let i = 0; i < 4; i++) codes.push((await a.inject('/api/auth/me')).statusCode);
    expect(codes).toEqual([401, 401, 429, 429]);
  });
});

describe('CSRF (Origin check)', () => {
  it('rejects a foreign Origin on POST with 403, with or without a session', async () => {
    const a = await make();
    const cookie = cookieOf(await login(a, LOGINS.admin));
    const evil = { origin: 'https://evil.example' };
    expect((await post(a, '/api/auth/logout', undefined, { ...evil, cookie })).statusCode).toBe(
      403,
    );
    expect(
      (await post(a, '/api/auth/login', { login: LOGINS.admin, password: PASSWORD }, evil))
        .statusCode,
    ).toBe(403);
    // The session survived the forged logout.
    expect((await a.inject({ url: '/api/auth/me', headers: { cookie } })).statusCode).toBe(200);
  });

  it('checks every unsafe request regardless of path form (encoded segments, unknown paths)', async () => {
    const a = await make();
    const evil = { origin: 'https://evil.example' };
    const cookie = cookieOf(await login(a, LOGINS.admin));
    const urls = [
      '/api/auth/logout',
      '/%61pi/auth/logout',
      '/api/%61uth/logout',
      '/%61pi/%61uth/logout',
      '/api/nothing-here',
      '/other/place',
    ];
    for (const url of urls) {
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'] as const) {
        const res = await a.inject({ method, url, headers: { ...evil, cookie } });
        expect([url, method, res.statusCode]).toEqual([url, method, 403]);
        expect(res.headers['set-cookie']).toBeUndefined();
      }
    }
    // The session survived all forged requests.
    expect((await a.inject({ url: '/api/auth/me', headers: { cookie } })).statusCode).toBe(200);
  });

  it('rejects a cookie-carrying POST that has no Origin; allows no-cookie, no-Origin clients', async () => {
    const a = await make();
    const cookie = cookieOf(await login(a, LOGINS.admin));
    const bare = (url: string, payload?: object, cookie?: string) =>
      a.inject({ method: 'POST', url, payload, headers: cookie ? { cookie } : {} });
    expect((await bare('/api/auth/logout', undefined, cookie)).statusCode).toBe(403);
    const res = await bare('/api/auth/login', { login: LOGINS.admin, password: PASSWORD });
    expect(res.statusCode).toBe(200);
  });

  it('accepts PUBLIC_URL as an allowed origin and never checks GET', async () => {
    const config = loadConfig({
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      PUBLIC_URL: 'https://tablo.example.org',
    });
    app = await buildApp({ config, db, checkDb: async () => {} });
    const ok = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { origin: 'https://tablo.example.org' },
      payload: { login: LOGINS.admin, password: PASSWORD },
    });
    expect(ok.statusCode).toBe(200);
    const get = await app.inject({
      url: '/api/auth/me',
      headers: { origin: 'https://evil.example' },
    });
    expect(get.statusCode).toBe(401);
  });
});

describe('lockout of a login that is foreign to a clinic page', () => {
  const OPTS = { maxFailedAttempts: 2, lockMs: 60_000, clinicMinFailureMs: 0 };
  const onClinic = (a: FastifyInstance, l: string, clinic: string, password = 'bad') =>
    post(a, '/api/auth/login', { login: l, password, clinic });
  const uuidOf = async (id: string) =>
    (await db.organization.findUniqueOrThrow({ where: { id } })).uuid;

  it('forgets the foreign-page counter when the lock of the account has expired in the database', async () => {
    const a = await make({ auth: OPTS });
    const home = await uuidOf(ids.org);
    const away = await uuidOf(ids.other);
    expect((await onClinic(a, LOGINS.viewer, home)).statusCode).toBe(401);
    expect((await onClinic(a, LOGINS.viewer, home)).statusCode).toBe(423);
    expect((await onClinic(a, LOGINS.viewer, away)).statusCode).toBe(423);
    await db.user.update({
      where: { id: ids.viewer },
      data: { lockedUntil: new Date(Date.now() - 1000) },
    });
    // The lock is over for the account, so it is over on the foreign page as well.
    expect((await onClinic(a, LOGINS.viewer, away)).statusCode).toBe(401);
  });

  it('forgets the foreign-page counter when the owner of the login changes the password', async () => {
    const a = await make({ auth: OPTS });
    const away = await uuidOf(ids.other);
    const passwordHash = await hashPassword(PASSWORD);
    const login = 'auth-test-phantom-pw';
    await db.user.create({
      data: { organizationId: ids.org, login, passwordHash, role: 'viewer', name: 'phantom' },
    });
    const cookie = cookieOf(await onClinic(a, login, await uuidOf(ids.org), PASSWORD));
    expect((await onClinic(a, login, away)).statusCode).toBe(401);
    const changed = await post(
      a,
      '/api/account/password',
      { currentPassword: PASSWORD, newPassword: 'another correct horse battery' },
      { cookie },
    );
    expect(changed.statusCode).toBe(204);
    // One failure is counted again from zero: it does not reach the limit of two.
    expect((await onClinic(a, login, away)).statusCode).toBe(401);
  });
});
