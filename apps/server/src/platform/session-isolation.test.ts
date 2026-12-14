// One origin, two sessions (ADR 0027): the cabinet and the platform never accept each other's cookie,
// Origin checks hold with one shared origin, and the rate-limit buckets are independent.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sessionCookieName } from '../auth/cookies.js';
import { hashPassword } from '../auth/passwords.js';
import { platformCookieName } from './cookies.js';
import {
  cookieOf,
  errCode,
  makePlatformKit,
  PASSWORD,
  type PlatformKit,
  type TestUser,
} from './test-kit.js';

const NOT_PROD = { isProduction: false };
const CABINET_NAME = sessionCookieName(NOT_PROD);
const PLATFORM_NAME = platformCookieName(NOT_PROD);
const ONE = 'https://display.example.org';
const FOREIGN = 'https://evil.example.com';
const LOGIN = 'piso-clinic-admin';

let k: PlatformKit;
let owner: TestUser;
let orgId = '';
let cabinet = ''; // "medtablo_cabinet=<token>"
let platform = ''; // "medtablo_platform=<token>"
const tokenOf = (c: string) => c.slice(c.indexOf('=') + 1);

const get = (url: string, cookie: string, origin?: string) =>
  k.app.inject({
    method: 'GET',
    url,
    headers: { cookie, ...(origin ? { origin } : {}) },
  });
const post = (url: string, payload: unknown, headers: Record<string, string> = {}) =>
  k.app.inject({ method: 'POST', url, payload: payload as object, headers });

beforeAll(async () => {
  k = await makePlatformKit({
    prefix: 'piso',
    env: { PUBLIC_URL: ONE, CABINET_ORIGIN: ONE, PLATFORM_ORIGINS: ONE, CORS_ORIGINS: '' },
  });
  owner = await k.user('owner');
  orgId = (await k.db.organization.create({ data: { name: 'piso clinic' } })).id;
  await k.db.user.create({
    data: {
      organizationId: orgId,
      login: LOGIN,
      passwordHash: await hashPassword(PASSWORD),
      role: 'admin',
    },
  });
  const res = await post('/api/auth/login', { login: LOGIN, password: PASSWORD }, { origin: ONE });
  expect(res.statusCode).toBe(200);
  cabinet = cookieOf(res);
  const p = await k.login(
    { email: owner.email, password: PASSWORD, code: k.code(owner) },
    { origin: ONE },
  );
  expect(p.statusCode).toBe(200);
  platform = cookieOf(p);
}, 600_000);

afterAll(async () => {
  await k.app.auditIdle();
  await k.db.auditLog.deleteMany({ where: { organizationId: orgId } });
  await k.db.session.deleteMany({ where: { organizationId: orgId } });
  await k.db.user.deleteMany({ where: { organizationId: orgId } });
  await k.db.organization.delete({ where: { id: orgId } });
  await k.close();
});

describe('each guard reads only its own cookie', () => {
  it('uses the dedicated names', () => {
    expect(cabinet).toMatch(new RegExp(`^${CABINET_NAME}=`));
    expect(platform).toMatch(new RegExp(`^${PLATFORM_NAME}=`));
  });

  it('a cabinet session does not open /api/platform, even sent there by the browser (Path=/api)', async () => {
    expect((await get('/api/platform/auth/me', cabinet)).statusCode).toBe(401);
  });

  it('a cabinet token under the platform cookie name is refused', async () => {
    const forged = `${PLATFORM_NAME}=${tokenOf(cabinet)}`;
    expect((await get('/api/platform/auth/me', forged)).statusCode).toBe(401);
  });

  it('a platform token under the cabinet cookie name is refused', async () => {
    const forged = `${CABINET_NAME}=${tokenOf(platform)}`;
    expect((await get('/api/auth/me', forged)).statusCode).toBe(401);
  });

  it('the platform cookie alone does not open the cabinet', async () => {
    expect((await get('/api/auth/me', platform)).statusCode).toBe(401);
  });

  it('with both cookies each side sees its own user', async () => {
    const both = `${cabinet}; ${platform}`;
    const c = await get('/api/auth/me', both);
    expect(c.statusCode).toBe(200);
    expect((c.json() as { user: { login: string } }).user.login).toBe(LOGIN);
    const p = await get('/api/platform/auth/me', both);
    expect(p.statusCode).toBe(200);
    expect((p.json() as { user: { email: string } }).user.email).toBe(owner.email);
  });

  it('the retired cabinet cookie name opens nothing', async () => {
    expect((await get('/api/auth/me', `medtablo_session=${tokenOf(cabinet)}`)).statusCode).toBe(
      401,
    );
    expect(
      (await get('/api/platform/auth/me', `medtablo_platform_session=${tokenOf(platform)}`))
        .statusCode,
    ).toBe(401);
  });

  it('logging out of one side leaves the other session alive', async () => {
    const both = `${cabinet}; ${platform}`;
    const out = await post('/api/auth/logout', undefined, { origin: ONE, cookie: both });
    expect(out.statusCode).toBe(204);
    // The platform session is a different row and cookie: untouched.
    expect((await get('/api/platform/auth/me', platform)).statusCode).toBe(200);
    // Sign the cabinet back in for the following tests.
    const res = await post(
      '/api/auth/login',
      { login: LOGIN, password: PASSWORD },
      { origin: ONE },
    );
    cabinet = cookieOf(res);
  });
});

describe('the retired cabinet cookie is erased', () => {
  it('on sign-in and on sign-out, once, with its old path', async () => {
    const login = await post(
      '/api/auth/login',
      { login: LOGIN, password: PASSWORD },
      { origin: ONE },
    );
    const setCookies = ([] as string[]).concat(login.headers['set-cookie'] ?? []);
    expect(setCookies[0]).toMatch(new RegExp(`^${CABINET_NAME}=`));
    expect(setCookies.some((c) => /^medtablo_session=;.*Path=\/;/.test(c))).toBe(true);
    const out = await post('/api/auth/logout', undefined, { origin: ONE, cookie: cookieOf(login) });
    const cleared = ([] as string[]).concat(out.headers['set-cookie'] ?? []);
    expect(cleared.some((c) => /^medtablo_session=;/.test(c))).toBe(true);
  });
});

describe('Origin checks with one shared origin', () => {
  it('the platform refuses an unsafe request without Origin and with a foreign one', async () => {
    const noOrigin = await post('/api/platform/auth/logout', undefined, { cookie: platform });
    expect(noOrigin.statusCode).toBe(403);
    expect(errCode(noOrigin)).toBe('csrf_origin');
    const foreign = await post('/api/platform/auth/logout', undefined, {
      cookie: platform,
      origin: FOREIGN,
    });
    expect(foreign.statusCode).toBe(403);
    expect(errCode(foreign)).toBe('csrf_origin');
  });

  it('the cabinet refuses an unsafe request with a cookie and no Origin, or a foreign Origin', async () => {
    for (const headers of [
      { cookie: cabinet } as Record<string, string>,
      { cookie: cabinet, origin: FOREIGN },
    ]) {
      const res = await post('/api/auth/logout', undefined, headers);
      expect(res.statusCode).toBe(403);
      expect(errCode(res)).toBe('csrf_origin');
    }
  });

  it('a platform request with a null Origin is refused too', async () => {
    const res = await post('/api/platform/auth/logout', undefined, { origin: 'null' });
    expect(res.statusCode).toBe(403);
  });

  it('the shared origin is accepted on both sides', async () => {
    expect(
      (
        await post(
          '/api/auth/login',
          { login: LOGIN, password: 'wrong-password-123' },
          { origin: ONE },
        )
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await post(
          '/api/platform/auth/login',
          { email: 'x@y.zz', password: 'p', code: '000000' },
          { origin: ONE },
        )
      ).statusCode,
    ).toBe(401);
  });

  it('cabinet CORS never lets a foreign origin read the platform API', async () => {
    const res = await k.app.inject({
      method: 'GET',
      url: '/api/platform/auth/me',
      headers: { origin: FOREIGN, cookie: platform },
    });
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('SameSite=Strict and the links from e-mail (invitation, password reset)', () => {
  // Opening the link from a letter is a cross-site navigation: the browser sends NO cabinet cookie
  // with the first page load, which is fine. The page reads the one-time token from the URL
  // fragment and calls the API from the same site, so these calls need no session cookie at all.
  it('accepting an invitation needs no session cookie, only the shared Origin', async () => {
    const res = await post(
      '/api/auth/invitations/accept',
      { token: 'A'.repeat(43), login: 'nobody-here', password: 'a long enough password 1' },
      { origin: ONE },
    );
    expect(res.statusCode).not.toBe(403);
    expect(res.statusCode).toBeGreaterThanOrEqual(400); // unknown token, but not a CSRF refusal
    expect(res.statusCode).toBeLessThan(500);
  });

  it('confirming a password reset needs no session cookie, only the shared Origin', async () => {
    const res = await post(
      '/api/auth/password-reset/confirm',
      { token: 'A'.repeat(43), password: 'a long enough password 1' },
      { origin: ONE },
    );
    expect(res.statusCode).not.toBe(403);
    expect(res.statusCode).toBeLessThan(500);
  });

  it('requesting a reset works from the sign-in page without a cookie', async () => {
    const res = await post(
      '/api/auth/password-reset/request',
      { identifier: 'nobody@x.org' },
      { origin: ONE },
    );
    expect(res.statusCode).toBe(202);
  });
});
