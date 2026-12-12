// GET /api/platform/monitoring (СА-7) and the extended /api/health: who may read what.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makePlatformKit, PLATFORM_ORIGIN, type PlatformKit } from '../platform/test-kit.js';

let kit: PlatformKit;
beforeAll(async () => {
  kit = await makePlatformKit({ prefix: 'mon' });
});
afterAll(async () => {
  await kit.close();
});

const get = (cookie?: string) =>
  kit.app.inject({
    method: 'GET',
    url: '/api/platform/monitoring',
    headers: { origin: PLATFORM_ORIGIN, ...(cookie ? { cookie } : {}) },
  });

describe('GET /api/platform/monitoring', () => {
  it('needs a platform session', async () => {
    expect((await get()).statusCode).toBe(401);
  });

  it('owner and manager read the snapshot', async () => {
    for (const role of ['owner', 'manager'] as const) {
      const cookie = await kit.session(await kit.user(`r-${role}`, role));
      const res = await get(cookie);
      expect(res.statusCode, role).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      const body = res.json();
      expect(body).toMatchObject({
        db: 'ok',
        accessStatusJob: { stale: false },
        alerts: { status: 'no_token', problem: false },
        notifications: { channel: 'console' },
        problems: expect.any(Array),
      });
      expect(body.screens).toMatchObject({
        paired: expect.any(Number),
        online: expect.any(Number),
        offline: expect.any(Number),
      });
    }
  });

  it('is in the route table behind platformGuard(owner, manager)', () => {
    const row = kit.app.routeTable.find((r) => r.url === '/api/platform/monitoring');
    expect(row?.platformRoles).toEqual(['owner', 'manager']);
  });
});

describe('GET /api/health', () => {
  it('adds the alerts poller state and nothing sensitive', async () => {
    const res = await kit.app.inject('/api/health');
    expect(res.statusCode).toBe(200);
    expect(res.json().alerts).toEqual({ status: 'no_token', hasData: false, snapshotAgeSec: null });
    expect(res.body).not.toMatch(/screens|error|hunter/i);
  });
});
