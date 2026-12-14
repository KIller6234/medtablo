import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { BoundedTtlCache, DEFAULT_API_RATE_LIMIT, isExcluded } from './rate-limit.js';
import { SESSION_COOKIE } from './auth/cookies.js';
import { errCode, makeKit, ORIGIN, type Kit } from './screens/test-kit.js';

let k: Kit;
beforeAll(async () => {
  k = await makeKit({
    prefix: 'arl',
    app: { apiRateLimit: { read: 3, write: 2, windowMs: 60_000 } },
  });
}, 600_000);
beforeEach(async () => {
  await k.reset();
});
afterAll(async () => {
  await k.close();
});

const get = (who?: string, ip?: string) => k.call('GET', '/api/floors', who, undefined, ip);

describe('global API rate limit', () => {
  it('limits an authenticated user per session user, with Retry-After and no-store', async () => {
    for (let i = 0; i < 3; i++) expect((await get('admin', '10.1.0.1')).statusCode).toBe(200);
    const r = await get('admin', '10.1.0.1');
    expect(r.statusCode).toBe(429);
    expect(errCode(r)).toBe('too_many_requests');
    expect(Number(r.headers['retry-after'])).toBeGreaterThan(0);
    expect(r.headers['cache-control']).toBe('no-store');
  });

  it('colleagues behind one NAT address do not share a bucket', async () => {
    for (let i = 0; i < 4; i++) await get('admin2', '10.1.0.2');
    expect((await get('admin2', '10.1.0.2')).statusCode).toBe(429);
    for (const who of ['editor', 'viewer']) {
      expect((await get(who, '10.1.0.2')).statusCode, who).toBe(200);
    }
  });

  it('a user is limited whatever the IP (the key is the user, not the address)', async () => {
    for (let i = 0; i < 3; i++) await get('other', `10.1.1.${i + 1}`);
    expect((await get('other', '10.1.1.99')).statusCode).toBe(429);
  });

  it('writes have their own, smaller bucket; reads stay available', async () => {
    const put = () =>
      k.call('PUT', '/api/appearance', 'admin2', { theme: 'blue', largeText: false }, '10.1.2.1');
    // admin2 already used its read bucket above; reads and writes are counted apart
    expect((await put()).statusCode).toBe(200);
    expect((await put()).statusCode).toBe(200);
    expect((await put()).statusCode).toBe(429);
  });

  it('an unauthenticated flood is limited by the IP bucket, other addresses are not affected', async () => {
    for (let i = 0; i < 3; i++) expect((await get(undefined, '10.2.0.1')).statusCode).toBe(401);
    expect((await get(undefined, '10.2.0.1')).statusCode).toBe(429);
    expect((await get(undefined, '10.2.0.2')).statusCode).toBe(401);
  });

  it('forged session cookies do not give a fresh bucket each time', async () => {
    const fake = () =>
      k.app.inject({
        method: 'GET',
        url: '/api/floors',
        remoteAddress: '10.3.0.1',
        headers: { origin: ORIGIN, cookie: `${SESSION_COOKIE}=${randomBytes(16).toString('hex')}` },
      });
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) codes.push((await fake()).statusCode);
    expect(codes.slice(0, 3)).toEqual([401, 401, 401]);
    expect(codes.slice(3)).toEqual([429, 429]);
  });

  it('player routes and health keep their own limits (not counted here)', async () => {
    for (let i = 0; i < 8; i++) {
      expect((await k.player('GET', '/api/player/state', { ip: '10.4.0.1' })).statusCode).toBe(401);
      expect((await k.player('GET', '/api/health', { ip: '10.4.0.1' })).statusCode).toBe(200);
    }
  });

  it('login and the other /api/auth routes keep their own limiter', async () => {
    for (let i = 0; i < 6; i++) {
      const r = await k.app.inject({
        method: 'GET',
        url: '/api/auth/me',
        remoteAddress: '10.5.0.1',
        headers: { origin: ORIGIN },
      });
      expect(r.statusCode).not.toBe(429);
    }
  });
});

describe('session lookups of the limiter', () => {
  const withCookie = (url: string, cookie: string, ip: string) =>
    k.app.inject({
      method: 'GET',
      url,
      remoteAddress: ip,
      headers: { origin: ORIGIN, cookie: `${SESSION_COOKIE}=${cookie}` },
    });

  it('the same random cookie costs one database lookup per window (negative cache)', async () => {
    const spy = vi.spyOn(k.app.authService, 'peekUserId');
    const cookie = randomBytes(16).toString('hex');
    for (let i = 0; i < 6; i++) await withCookie('/api/floors', cookie, '10.6.0.1');
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });

  it('excluded routes do no lookup at all', async () => {
    const spy = vi.spyOn(k.app.authService, 'peekUserId');
    for (const url of ['/api/health', '/api/player/state', '/api/auth/me', '/index.html']) {
      for (let i = 0; i < 3; i++)
        await withCookie(url, randomBytes(16).toString('hex'), '10.6.0.2');
    }
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe('BoundedTtlCache', () => {
  it('evicts the oldest entry first and keeps the recent ones', () => {
    const c = new BoundedTtlCache<number>(3);
    for (const [i, key] of ['a', 'b', 'c', 'd', 'e'].entries()) c.set(key, i, 1000);
    expect(c.size).toBe(3);
    expect(c.get('a')).toBeUndefined();
    expect(c.get('b')).toBeUndefined();
    expect([c.get('c')?.value, c.get('d')?.value, c.get('e')?.value]).toEqual([2, 3, 4]);
  });
  it('a refreshed key becomes the newest; entries expire by TTL', () => {
    let now = 0;
    const c = new BoundedTtlCache<number>(2, () => now);
    c.set('a', 1, 100);
    c.set('b', 2, 100);
    c.set('a', 3, 100); // a is newest now
    c.set('c', 4, 100); // evicts b
    expect(c.get('b')).toBeUndefined();
    expect(c.get('a')?.value).toBe(3);
    now = 101;
    expect(c.get('a')).toBeUndefined();
    expect(c.size).toBe(1);
  });
});

describe('production defaults', () => {
  it('are 300 reads / 60 writes per minute', () => {
    expect(DEFAULT_API_RATE_LIMIT).toEqual({ read: 300, write: 60, windowMs: 60_000 });
  });
  it('an app built without apiRateLimit answers 429 on the 61st write of one user', async () => {
    const p = await makeKit({ prefix: 'arlp', productionRateLimit: true });
    try {
      const put = () =>
        p.call('PUT', '/api/appearance', 'admin', { theme: 'blue', largeText: false });
      for (let i = 0; i < 60; i++) expect((await put()).statusCode, `write ${i + 1}`).toBe(200);
      expect((await put()).statusCode).toBe(429);
      // reads have their own bucket
      expect((await p.call('GET', '/api/floors', 'admin')).statusCode).toBe(200);
    } finally {
      await p.close();
    }
  }, 120_000);
});

describe('the platform API has its own limits (ADR 0027)', () => {
  const req = (url: string, matched?: string) =>
    ({ url, routeOptions: matched === undefined ? {} : { url: matched } }) as Parameters<
      typeof isExcluded
    >[0];
  it('is excluded from the bucket of the cabinet API, matched or not', () => {
    expect(isExcluded(req('/api/platform/clients', '/api/platform/clients'))).toBe(true);
    expect(isExcluded(req('/api/platform/nope'))).toBe(true);
    expect(isExcluded(req('/api/platform'))).toBe(true);
  });
  it('does not exclude the cabinet API or a look-alike prefix', () => {
    expect(isExcluded(req('/api/floors', '/api/floors'))).toBe(false);
    expect(isExcluded(req('/api/platformer', '/api/platformer'))).toBe(false);
    expect(isExcluded(req('/api/platformer'))).toBe(false);
  });
});
