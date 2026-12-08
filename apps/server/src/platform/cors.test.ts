// The superadmin UI is same-origin with its API: no CORS headers under /api/platform (audit P2).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CLIENT_ORIGIN, makePlatformKit, PLATFORM_ORIGIN, type PlatformKit } from './test-kit.js';

let k: PlatformKit;
beforeAll(async () => {
  k = await makePlatformKit({
    prefix: 'pcors',
    env: { CORS_ORIGINS: `${CLIENT_ORIGIN},${PLATFORM_ORIGIN}` },
  });
}, 600_000);
afterAll(async () => {
  await k.close();
});

const corsHeaders = (headers: Record<string, unknown>) =>
  Object.keys(headers).filter((h) => h.startsWith('access-control-'));

const paths = [
  '/api/platform',
  '/api/platform/auth/me',
  '/api/platform/auth/me?x=1',
  '/api/platform/no-such-route',
  '/api/%70latform/auth/me',
];

describe('CORS', () => {
  it.each(paths)('no headers on GET %s', async (url) => {
    for (const origin of [CLIENT_ORIGIN, PLATFORM_ORIGIN]) {
      const res = await k.app.inject({ method: 'GET', url, headers: { origin } });
      expect(corsHeaders(res.headers)).toEqual([]);
    }
  });

  it.each(paths)('no preflight answer for %s', async (url) => {
    const res = await k.app.inject({
      method: 'OPTIONS',
      url,
      headers: { origin: CLIENT_ORIGIN, 'access-control-request-method': 'POST' },
    });
    expect(res.statusCode).toBe(404);
    expect(corsHeaders(res.headers)).toEqual([]);
  });

  it('the client API keeps its allow-list', async () => {
    const res = await k.app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { origin: CLIENT_ORIGIN },
    });
    expect(res.headers['access-control-allow-origin']).toBe(CLIENT_ORIGIN);
    expect(res.headers['access-control-allow-credentials']).toBe('true');
    const preflight = await k.app.inject({
      method: 'OPTIONS',
      url: '/api/auth/login',
      headers: { origin: CLIENT_ORIGIN, 'access-control-request-method': 'POST' },
    });
    expect(preflight.statusCode).toBe(204);
    expect(preflight.headers['access-control-allow-methods']).toContain('PATCH');
  });
});
