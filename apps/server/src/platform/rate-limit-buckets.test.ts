// Separate rate-limit buckets for the cabinet sign-in and the platform sign-in (ADR 0027).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makePlatformKit, type PlatformKit } from './test-kit.js';

const ONE = 'https://display.example.org';
let k: PlatformKit;

beforeAll(async () => {
  k = await makePlatformKit({
    prefix: 'prlb',
    env: { PUBLIC_URL: ONE, CABINET_ORIGIN: ONE, PLATFORM_ORIGINS: ONE, CORS_ORIGINS: '' },
    app: {
      auth: { loginRateLimit: { max: 3, timeWindowMs: 60_000 } },
      platform: { loginRateLimit: { max: 3, timeWindowMs: 60_000 } },
    },
  });
}, 600_000);
afterAll(async () => k.close());

const cabinetLogin = (ip: string) =>
  k.app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { login: 'prlb-nobody', password: 'wrong-password-123' },
    headers: { origin: ONE },
    remoteAddress: ip,
  });
const platformLogin = (ip: string) =>
  k.login(
    { email: 'prlb@x.org', password: 'wrong-password-123', code: '000000' },
    { origin: ONE, ip },
  );

const statuses = async (
  f: (ip: string) => Promise<{ statusCode: number }>,
  ip: string,
  n: number,
) => {
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push((await f(ip)).statusCode);
  return out;
};

describe('independent counters from the same address', () => {
  it('exhausting the platform sign-in does not touch the cabinet sign-in', async () => {
    const ip = '10.20.0.1';
    const p = await statuses(platformLogin, ip, 5);
    expect(p.slice(0, 3)).not.toContain(429);
    expect(p.slice(3)).toEqual([429, 429]);
    const c = await statuses(cabinetLogin, ip, 3);
    expect(c).not.toContain(429);
  });

  it('exhausting the cabinet sign-in does not touch the platform sign-in', async () => {
    const ip = '10.20.0.2';
    const c = await statuses(cabinetLogin, ip, 5);
    expect(c.slice(3)).toEqual([429, 429]);
    const p = await statuses(platformLogin, ip, 3);
    expect(p).not.toContain(429);
  });
});

describe('the branded sign-in page and the screen codes use their own buckets', () => {
  it('a spent platform sign-in budget leaves them untouched', async () => {
    const ip = '10.20.0.3';
    const p = await statuses(platformLogin, ip, 5);
    expect(p.slice(3)).toEqual([429, 429]);
    const branding = await k.app.inject({
      method: 'GET',
      url: '/api/public/branding/prlb-no-such-clinic',
      remoteAddress: ip,
    });
    expect(branding.statusCode).not.toBe(429);
    const pair = await k.app.inject({
      method: 'POST',
      url: '/api/player/pair/request',
      payload: { client: 'browser', v: '1.0.0' },
      headers: { origin: ONE },
      remoteAddress: ip,
    });
    expect(pair.statusCode).toBe(201);
  });

  it('spending the screen-code and branding budgets does not touch the platform sign-in', async () => {
    const ip = '10.20.0.4';
    for (let i = 0; i < 5; i++) {
      await k.app.inject({
        method: 'GET',
        url: `/api/public/branding/prlb-none-${i}`,
        remoteAddress: ip,
      });
    }
    expect(await statuses(platformLogin, ip, 3)).not.toContain(429);
  });
});
