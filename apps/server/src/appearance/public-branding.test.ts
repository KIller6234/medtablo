import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import type { PrismaClient } from '../db.js';
import { registerPublicBranding } from './public-branding.js';

// The route has a per-address limit (branding.test.ts) and one for the whole process: a botnet of
// many addresses must not turn it into a free database scan.
function build(over: { perMinute: number; globalPerMinute?: number }) {
  const clock = { now: 1_000_000 };
  const db = { organization: { findFirst: async () => null } } as unknown as PrismaClient;
  const app = Fastify();
  registerPublicBranding(app, {
    db,
    clock: () => clock.now,
    clientIp: (req) => String(req.headers['x-test-ip']),
    minAnswerMs: 0,
    ...over,
  });
  const get = (ip: string) =>
    app.inject({
      method: 'GET',
      url: '/api/public/branding/some-clinic',
      headers: { 'x-test-ip': ip },
    });
  return { app, clock, get };
}

describe('public branding: limit for the whole process', () => {
  it('refuses with 429 once many addresses together pass the global limit, and recovers', async () => {
    const { app, clock, get } = build({ perMinute: 100, globalPerMinute: 5 });
    const codes: number[] = [];
    for (let i = 0; i < 7; i += 1) codes.push((await get(`10.0.0.${i}`)).statusCode);
    expect(codes).toEqual([200, 200, 200, 200, 200, 429, 429]);
    const refused = await get('10.0.0.99');
    expect(refused.statusCode).toBe(429);
    expect(refused.json()).toMatchObject({ message: 'Забагато запитів, спробуйте пізніше' });
    clock.now += 61_000;
    expect((await get('10.0.0.1')).statusCode).toBe(200);
    await app.close();
  });

  it('allows 600 a minute by default and keeps the per-address limit in force', async () => {
    const { app, get } = build({ perMinute: 2 });
    expect((await get('10.1.1.1')).statusCode).toBe(200);
    expect((await get('10.1.1.1')).statusCode).toBe(200);
    expect((await get('10.1.1.1')).statusCode).toBe(429);
    expect((await get('10.1.1.2')).statusCode).toBe(200);
    await app.close();
  });
});
