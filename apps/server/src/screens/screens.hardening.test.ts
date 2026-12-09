// Fixes of the 2.5 review: unknown-token throttling on heartbeat and status, default pairing
// limits, rejected-code logging. Own kit (default limits, warn logs).
import { randomBytes } from 'node:crypto';
import { SCREEN_LIMITS } from '@medtablo/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { hashScreenToken } from './guards.js';
import { DEFAULT_LIMITS } from './limits.js';
import { errCode, makeKit, type Kit } from './test-kit.js';

let k: Kit;
beforeAll(async () => {
  k = await makeKit({ prefix: 'scr-hard', logLevel: 'warn' });
}, 600_000);
beforeEach(async () => {
  await k.reset();
  k.logs.length = 0;
});
afterAll(() => k.close());

const GOOD = { v: '1.0.0', mode: 'schedule', client: 'browser' };
const randomToken = () => `st_${randomBytes(32).toString('base64url')}`;
const beat = (token: string, ip?: string) =>
  k.player('POST', '/api/player/heartbeat', { token, payload: GOOD, ...(ip ? { ip } : {}) });

describe('heartbeat with unknown tokens', () => {
  it('300 random tokens from one IP: 429 after the threshold WITHOUT a database lookup; a valid screen still works', async () => {
    const s = await k.pairScreen();
    expect((await beat(s.token)).statusCode).toBe(200);
    const spy = vi.spyOn(k.db.screen, 'findUnique');
    try {
      const codes: number[] = [];
      for (let i = 0; i < 300; i++) codes.push((await beat(randomToken())).statusCode);
      const limit = DEFAULT_LIMITS.heartbeatUnknownPerMin;
      expect(codes.slice(0, limit).every((c) => c === 401)).toBe(true);
      expect(codes.slice(limit).every((c) => c === 429)).toBe(true);
      expect(spy.mock.calls.length).toBeLessThanOrEqual(limit);
      const before = spy.mock.calls.length;
      expect((await beat(s.token)).statusCode).toBe(200); // same IP, known token
      expect(spy.mock.calls.length).toBe(before + 1);
    } finally {
      spy.mockRestore();
    }
  });

  it('a freshly paired screen that never beat is not throttled by garbage from its IP', async () => {
    const s = await k.pairScreen();
    for (let i = 0; i < 100; i++) await beat(randomToken());
    expect((await beat(s.token)).statusCode).toBe(200);
  });

  it('the global counter stops a flood spread over many IPs', async () => {
    const limit = DEFAULT_LIMITS.heartbeatUnknownGlobalPerMin;
    const codes: number[] = [];
    for (let i = 0; i < limit + 20; i++) {
      codes.push(
        (await beat(randomToken(), `10.${i % 250}.${Math.floor(i / 250)}.${(i % 50) + 1}`))
          .statusCode,
      );
    }
    expect(codes.slice(limit).every((c) => c === 429)).toBe(true);
  });
});

describe('heartbeat with unknown tokens: charge before the lookup (as on the WebSocket)', () => {
  it('a concurrent burst of random tokens cannot all slip under the limit', async () => {
    const spy = vi.spyOn(k.db.screen, 'findUnique');
    try {
      const limit = DEFAULT_LIMITS.heartbeatUnknownPerMin;
      const codes = (await Promise.all(Array.from({ length: 300 }, () => beat(randomToken())))).map(
        (r) => r.statusCode,
      );
      expect(codes.filter((c) => c === 401).length).toBeLessThanOrEqual(limit);
      expect(spy.mock.calls.length).toBeLessThanOrEqual(limit);
    } finally {
      spy.mockRestore();
    }
  });

  it("a database failure is not the token's fault: 500, and the budget is given back", async () => {
    const spy = vi.spyOn(k.db.screen, 'findUnique').mockRejectedValue(new Error('db down'));
    try {
      const limit = DEFAULT_LIMITS.heartbeatUnknownPerMin;
      for (let i = 0; i < limit + 5; i++) expect((await beat(randomToken())).statusCode).toBe(500);
    } finally {
      spy.mockRestore();
    }
    expect((await beat(randomToken())).statusCode).toBe(401); // not throttled
  });

  it('a valid screen the process has not seen yet gets its charge back: first requests never eat the budget', async () => {
    const limit = DEFAULT_LIMITS.heartbeatUnknownPerMin;
    for (let i = 0; i < limit - 1; i++) expect((await beat(randomToken())).statusCode).toBe(401);
    for (let i = 0; i < 3; i++) {
      // A row the process never saw succeed (e.g. created by another instance): not in `known`.
      const token = randomToken();
      await k.db.screen.create({
        data: {
          organizationId: k.ids.org,
          name: `unseen${i}`,
          tokenHash: hashScreenToken(token),
        },
      });
      expect((await beat(token)).statusCode).toBe(200);
    }
    expect((await beat(randomToken())).statusCode).toBe(401); // the last slot is still there
  });

  it('a request refused by the per-token limit gives its charge back', async () => {
    const perToken = DEFAULT_LIMITS.heartbeatPerMin;
    const limit = DEFAULT_LIMITS.heartbeatUnknownPerMin;
    const same = randomToken();
    const codes: number[] = [];
    for (let i = 0; i < perToken + 10; i++) codes.push((await beat(same)).statusCode);
    expect(codes.slice(perToken).every((c) => c === 429)).toBe(true);
    // only the `perToken` real attempts were charged; the 10 refused ones were refunded
    for (let i = 0; i < limit - perToken; i++) {
      expect((await beat(randomToken())).statusCode).toBe(401);
    }
  });
});

describe('a revoked token', () => {
  // Fill the unknown-token budget of the IP to limit - 1, then spend the revoked token's attempts:
  // DELETE forgets the token at once, so the 1st 401 is already counted and the 2nd is throttled.
  async function fillBudget() {
    const limit = DEFAULT_LIMITS.heartbeatUnknownPerMin;
    for (let i = 0; i < limit - 1; i++) expect((await beat(randomToken())).statusCode).toBe(401);
  }
  const throttledLog = () => k.logs.join('\n').includes('requests with unknown tokens throttled');

  it('after DELETE it counts as unknown again from the first request (heartbeat)', async () => {
    const s = await k.pairScreen();
    expect((await beat(s.token)).statusCode).toBe(200);
    expect((await k.call('DELETE', `/api/screens/${s.id}`, 'admin')).statusCode).toBe(204);
    await fillBudget();
    expect((await beat(s.token)).statusCode).toBe(401);
    expect((await beat(s.token)).statusCode).toBe(429);
    expect(throttledLog()).toBe(true);
  });

  it('pair/status answering unknown forgets the token too', async () => {
    const s = await k.pairScreen();
    expect((await beat(s.token)).statusCode).toBe(200);
    await k.call('DELETE', `/api/screens/${s.id}`, 'admin');
    const r = await k.player('GET', '/api/player/pair/status', { token: s.token });
    expect(r.json()).toMatchObject({ status: 'unknown' });
    await fillBudget();
    expect((await beat(s.token)).statusCode).toBe(401); // counted: it is unknown now
    expect((await beat(s.token)).statusCode).toBe(429);
    expect(throttledLog()).toBe(true);
  });
});

describe('pair/status with garbage tokens', () => {
  it('after 200 garbage tokens a valid pending token from the same IP still gets 200', async () => {
    const mine = await k.request('10.9.0.1');
    for (let i = 0; i < 200; i++) {
      await k.player('GET', '/api/player/pair/status', { token: randomToken(), ip: '10.9.0.1' });
    }
    const blocked = await k.player('GET', '/api/player/pair/status', {
      token: randomToken(),
      ip: '10.9.0.1',
    });
    expect(blocked.statusCode).toBe(429);
    const r = await k.player('GET', '/api/player/pair/status', {
      token: mine.token,
      ip: '10.9.0.1',
    });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ status: 'pending', code: mine.code });
  });

  it('a paired token from the flooded IP is also answered', async () => {
    const s = await k.pairScreen();
    for (let i = 0; i < 200; i++) {
      await k.player('GET', '/api/player/pair/status', { token: randomToken() });
    }
    const r = await k.player('GET', '/api/player/pair/status', { token: s.token });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ status: 'paired' });
  });
});

describe('default pairing limits (NAT of a hospital)', () => {
  it('defaults', () => {
    expect(DEFAULT_LIMITS).toMatchObject({ ipLive: 30, ipPerMin: 20, globalLive: 1000 });
    expect(DEFAULT_LIMITS.globalPerMin).toBe(120);
  });

  it('20 requests per minute per IP, the 21st is 429', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 21; i++) codes.push((await k.request('10.8.0.1')).res.statusCode);
    expect(codes.slice(0, 20).every((c) => c === 201)).toBe(true);
    expect(codes[20]).toBe(429);
  });

  it('30 live codes per IP, the 31st is 429 until some expire', async () => {
    for (let i = 0; i < 30; i++) {
      expect((await k.request('10.8.1.1')).res.statusCode).toBe(201);
      k.clock.advance(10_000); // 30 codes span 5 min: all still inside the 10 min TTL
    }
    const over = await k.request('10.8.1.1');
    expect(over.res.statusCode).toBe(429);
    expect(errCode(over.res)).toBe('rate_limited');
    k.clock.advance(SCREEN_LIMITS.pairTtlMs);
    expect((await k.request('10.8.1.1')).res.statusCode).toBe(201);
  });
});

describe('rejected code attempts are logged', () => {
  const lines = () => k.logs.map((l) => JSON.parse(l) as Record<string, unknown>);
  const events = () => lines().filter((l) => l.msg === 'pair code attempt');

  it('a wrong code logs pair_code_rejected with user and organization, never the code', async () => {
    const live = await k.request('10.7.0.1');
    const wrong = live.code === '123456' ? '654321' : '123456';
    const r = await k.call('POST', '/api/screens/pair', 'admin', {
      code: wrong,
      name: 'x',
      floorId: null,
    });
    expect(r.statusCode).toBe(404);
    const e = events();
    expect(e).toHaveLength(1);
    expect(e[0]).toMatchObject({ outcome: 'pair_code_rejected', organizationId: k.ids.org });
    expect(e[0]!.userId).toEqual(expect.any(String));
    const raw = k.logs.join('');
    expect(raw).not.toContain(wrong);
    expect(raw).not.toContain(live.code);
    expect(
      await k.db.auditLog.count({ where: { organizationId: k.ids.org, action: 'create' } }),
    ).toBe(0);
  });

  it('a throttled admin logs pair_rate_limited (preview too)', async () => {
    const live = await k.request('10.7.1.1');
    const wrong = live.code === '123456' ? '654321' : '123456';
    for (let i = 0; i < 5; i++)
      await k.call('POST', '/api/screens/pair/preview', 'admin2', { code: wrong });
    const r = await k.call('POST', '/api/screens/pair/preview', 'admin2', { code: live.code });
    expect(r.statusCode).toBe(429);
    const outcomes = events().map((e) => e.outcome);
    expect(outcomes).toEqual([...Array(5).fill('pair_code_rejected'), 'pair_rate_limited']);
    expect(k.logs.join('')).not.toContain(live.code);
  });
});
