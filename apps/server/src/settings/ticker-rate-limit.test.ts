// Task D1: PUT /api/settings/ticker is limited per address (401 and 403 count) and per user.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeKit, type Kit } from '../screens/test-kit.js';

let k: Kit;
beforeAll(async () => {
  k = await makeKit({
    prefix: 'tickrl',
    app: { tickerRateLimit: { max: 3, windowMs: 60_000 } },
  });
}, 600_000);
afterAll(async () => {
  await k.db.settings.deleteMany({ where: { organizationId: { in: [k.ids.org, k.ids.other] } } });
  await k.close();
});

const body = { enabled: false, speed: 'normal', texts: {} };

describe('PUT /api/settings/ticker rate limit', () => {
  it('refuses the request after the window is used up, anonymous and forbidden ones included', async () => {
    expect(
      (await k.call('PUT', '/api/settings/ticker', undefined, body, '10.0.0.1')).statusCode,
    ).toBe(401);
    expect(
      (await k.call('PUT', '/api/settings/ticker', 'viewer', body, '10.0.0.1')).statusCode,
    ).toBe(403);
    expect(
      (await k.call('PUT', '/api/settings/ticker', 'admin', body, '10.0.0.1')).statusCode,
    ).toBe(200);
    const r = await k.call('PUT', '/api/settings/ticker', 'admin', body, '10.0.0.1');
    expect(r.statusCode).toBe(429);
    expect(r.json().error?.code ?? r.json().code).toBe('too_many_requests');
  });

  it('counts per user too, from other addresses', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 4; i++)
      codes.push(
        (await k.call('PUT', '/api/settings/ticker', 'viewer', body, `10.0.1.${i}`)).statusCode,
      );
    // The viewer is refused (403) until the per-user bucket is full, then 429.
    expect(codes.slice(0, 3)).toEqual([403, 403, 403]);
    // The admin bucket already holds one hit of the first test (the 429 there came from the address).
    const admin: number[] = [];
    for (let i = 0; i < 3; i++)
      admin.push(
        (await k.call('PUT', '/api/settings/ticker', 'admin', body, `10.0.2.${i}`)).statusCode,
      );
    expect(admin).toEqual([200, 200, 429]);
  });
});
