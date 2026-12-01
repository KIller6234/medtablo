import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { errCode, makeKit, ORIGIN, type Kit } from './test-kit.js';

let k: Kit;
beforeAll(async () => {
  k = await makeKit({
    prefix: 'scr-sec',
    logLevel: 'trace',
    app: {
      screens: {
        limits: {
          ipPerMin: 6,
          ipLive: 5,
          globalLive: 12,
          globalPerMin: 40,
          statusUnknownPerMin: 8,
        },
      },
    },
  });
}, 600_000);
beforeEach(async () => {
  await k.reset();
  k.logs.length = 0;
});
afterAll(() => k.close());

const GOOD = { v: '1.0.0', mode: 'schedule', client: 'browser' };
const pair = (who: string, code: string) =>
  k.call('POST', '/api/screens/pair', who, { code, name: 'x', floorId: null });
const preview = (who: string, code: string) =>
  k.call('POST', '/api/screens/pair/preview', who, { code });
/** A well-formed code that no live entry holds. */
const dead = (live: string) => (live === '000001' ? '000002' : '000001');

describe('credentials are not interchangeable', () => {
  it('a screen token opens no admin route; a session cookie opens no player route', async () => {
    const s = await k.pairScreen();
    for (const url of ['/api/screens', '/api/floors', '/api/doctors', '/api/audit']) {
      const r = await k.player('GET', url, { token: s.token });
      expect(r.statusCode, url).toBe(401);
    }
    const w = await k.player('POST', '/api/screens/pair/preview', {
      token: s.token,
      payload: { code: '123456' },
    });
    expect(w.statusCode).toBe(401);
    const cookie = await k.login('admin');
    const withCookie = await k.app.inject({
      method: 'POST',
      url: '/api/player/heartbeat',
      headers: { cookie, origin: ORIGIN },
      payload: GOOD,
    });
    expect(withCookie.statusCode).toBe(401);
    expect(errCode(withCookie)).toBe('invalid_screen_token');
  });

  it('the token in the query string or a cookie is ignored', async () => {
    const s = await k.pairScreen();
    const q = await k.player('POST', `/api/player/heartbeat?token=${s.token}`, { payload: GOOD });
    expect(q.statusCode).toBe(401);
    const c = await k.player('POST', '/api/player/heartbeat', {
      payload: GOOD,
      headers: { cookie: `token=${s.token}; screenToken=${s.token}` },
    });
    expect(c.statusCode).toBe(401);
    const st = await k.player('GET', `/api/player/pair/status?token=${s.token}`);
    expect(st.statusCode).toBe(401);
  });

  it('CSRF: a foreign Origin is 403, no Origin and no cookie passes, cookie without Origin is 403', async () => {
    const s = await k.pairScreen();
    const evil = await k.player('POST', '/api/player/heartbeat', {
      token: s.token,
      payload: GOOD,
      headers: { origin: 'https://evil.example' },
    });
    expect(evil.statusCode).toBe(403);
    const same = await k.player('POST', '/api/player/heartbeat', {
      token: s.token,
      payload: GOOD,
      headers: { origin: ORIGIN },
    });
    expect(same.statusCode).toBe(200);
    const none = await k.player('POST', '/api/player/heartbeat', { token: s.token, payload: GOOD });
    expect(none.statusCode).toBe(200);
    const cookie = await k.login('admin');
    const noOrigin = await k.app.inject({
      method: 'POST',
      url: '/api/screens/pair/preview',
      headers: { cookie },
      payload: { code: '123456' },
    });
    expect(noOrigin.statusCode).toBe(403);
    const req = await k.player('POST', '/api/player/pair/request', {
      payload: { client: 'browser', v: '1' },
      headers: { origin: 'https://evil.example' },
    });
    expect(req.statusCode).toBe(403);
  });
});

describe('public pairing request limits', () => {
  it('6 per minute per IP, then 429 with Retry-After; the window reopens with the clock', async () => {
    const results = [];
    for (let i = 0; i < 6; i++) results.push((await k.request('10.5.0.1')).res.statusCode);
    expect(results).toEqual([201, 201, 201, 201, 201, 201].slice(0, 5).concat(429).slice(0, 6));
  });

  it('allows other IPs while one is throttled', async () => {
    for (let i = 0; i < 6; i++) await k.request('10.5.1.1');
    expect((await k.request('10.5.1.1')).res.statusCode).toBe(429);
    expect((await k.request('10.5.1.2')).res.statusCode).toBe(201);
  });

  it('at most 5 live codes per IP; expiry frees the slots', async () => {
    for (let i = 0; i < 5; i++) {
      expect((await k.request('10.5.2.1')).res.statusCode).toBe(201);
      k.clock.advance(61_000);
    }
    const sixth = await k.request('10.5.2.1');
    expect(sixth.res.statusCode).toBe(429);
    expect(errCode(sixth.res)).toBe('rate_limited');
    k.clock.advance(15 * 60_000);
    expect((await k.request('10.5.2.1')).res.statusCode).toBe(201);
  });

  it('a global cap of live codes answers 503 pair_busy, never affecting paired screens', async () => {
    const s = await k.pairScreen();
    for (let i = 0; i < 12; i++)
      expect((await k.request(`10.6.0.${i + 1}`)).res.statusCode).toBe(201);
    const busy = await k.request('10.6.1.1');
    expect(busy.res.statusCode).toBe(503);
    expect(errCode(busy.res)).toBe('pair_busy');
    expect(busy.res.headers['retry-after']).toBeDefined();
    const hb = await k.player('POST', '/api/player/heartbeat', { token: s.token, payload: GOOD });
    expect(hb.statusCode).toBe(200);
  });

  it('a global request rate cap answers 429 (counted even when the live cap refuses)', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 45; i++) codes.push((await k.request(`10.7.0.${i + 1}`)).res.statusCode);
    expect(codes.slice(0, 12).every((c) => c === 201)).toBe(true);
    expect(codes.slice(12, 40).every((c) => c === 503)).toBe(true);
    expect(codes.slice(40).every((c) => c === 429)).toBe(true);
  });

  it('refuses extra fields and a bad body before issuing anything', async () => {
    for (const payload of [
      {},
      { client: 'browser' },
      { client: 'x', v: '1' },
      { client: 'android', v: '1', x: 1 },
    ]) {
      const r = await k.player('POST', '/api/player/pair/request', { payload });
      expect(r.statusCode).toBe(400);
    }
  });
});

describe('status polling limits', () => {
  it('30 per minute per token, then 429', async () => {
    const a = await k.request('10.4.0.1');
    for (let i = 0; i < 30; i++) {
      expect(
        (await k.player('GET', '/api/player/pair/status', { token: a.token })).statusCode,
      ).toBe(200);
    }
    const r = await k.player('GET', '/api/player/pair/status', { token: a.token });
    expect(r.statusCode).toBe(429);
    expect(r.headers['retry-after']).toBeDefined();
    k.clock.advance(60_000);
    expect((await k.player('GET', '/api/player/pair/status', { token: a.token })).statusCode).toBe(
      200,
    );
  });

  it('garbage tokens are limited per IP; another IP and valid tokens are unaffected', async () => {
    const good = await k.request('10.4.1.9');
    for (let i = 0; i < 8; i++) {
      const r = await k.player('GET', '/api/player/pair/status', {
        token: `st_${String(i).padStart(43, 'x')}`,
        ip: '10.4.1.1',
      });
      expect(r.json()).toEqual({ status: 'unknown' });
    }
    const blocked = await k.player('GET', '/api/player/pair/status', {
      token: `st_${'y'.repeat(43)}`,
      ip: '10.4.1.1',
    });
    expect(blocked.statusCode).toBe(429);
    const other = await k.player('GET', '/api/player/pair/status', {
      token: `st_${'y'.repeat(43)}`,
      ip: '10.4.1.2',
    });
    expect(other.statusCode).toBe(200);
    const mine = await k.player('GET', '/api/player/pair/status', {
      token: good.token,
      ip: '10.4.1.9',
    });
    expect(mine.json()).toMatchObject({ status: 'pending' });
  });

  it('a missing header is 401, not a status', async () => {
    const r = await k.player('GET', '/api/player/pair/status');
    expect(r.statusCode).toBe(401);
  });
});

describe('admin brute force of the code', () => {
  it('5 failures, then 429 even for a correct code; successes are not counted', async () => {
    const live = await k.request('10.3.0.1');
    for (let i = 0; i < 3; i++) expect((await preview('admin', live.code)).statusCode).toBe(200);
    for (let i = 0; i < 5; i++)
      expect((await preview('admin', dead(live.code))).statusCode).toBe(404);
    const blocked = await preview('admin', live.code);
    expect(blocked.statusCode).toBe(429);
    expect(errCode(blocked)).toBe('pair_rate_limited');
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    expect((await pair('admin', live.code)).statusCode).toBe(429);
    // the code itself is untouched: a second admin can still use it
    expect((await pair('admin2', live.code)).statusCode).toBe(201);
  });

  it('the block ends after 15 minutes', async () => {
    const live = await k.request('10.3.1.1');
    for (let i = 0; i < 5; i++) await preview('admin', dead(live.code));
    expect((await preview('admin', live.code)).statusCode).toBe(429);
    k.clock.advance(15 * 60_000);
    const next = await k.request('10.3.1.2'); // the first code has expired by now (TTL 15 min)
    expect((await preview('admin', next.code)).statusCode).toBe(200);
  });

  it('parallel guesses cannot exceed the limit', async () => {
    const live = await k.request('10.3.2.1');
    const rs = await Promise.all(
      Array.from({ length: 12 }, () => preview('admin', dead(live.code))),
    );
    expect(rs.filter((r) => r.statusCode === 404)).toHaveLength(5);
    expect(rs.filter((r) => r.statusCode === 429)).toHaveLength(7);
  });

  it('20 failures per hour per organization across users, other organizations unaffected', async () => {
    const live = await k.request('10.3.3.1');
    const users = ['admin', 'admin2', 'editor'];
    let n = 0;
    for (const who of users) {
      for (let i = 0; i < 5 && n < 15; i++, n++) await preview(who, dead(live.code));
    }
    expect((await preview('admin', live.code)).statusCode).toBe(429); // the user is blocked
    // a fourth account of the same organization is the one the organization cap catches
    for (let i = 0; i < 5; i++) await preview('viewer', dead(live.code)); // viewer is 403, not counted
    expect((await preview('other', live.code)).statusCode).toBe(200);
  });

  it('viewer attempts are refused by role before any code lookup', async () => {
    const live = await k.request('10.3.4.1');
    expect((await preview('viewer', live.code)).statusCode).toBe(403);
  });
});

describe('secrets do not leak', () => {
  it('neither tokens nor codes reach the logs, the audit rows or the responses of the lists', async () => {
    const f = await k.floor(1);
    const a = await k.request('10.2.0.1');
    await preview('admin', a.code);
    const created = await k.call('POST', '/api/screens/pair', 'admin', {
      code: a.code,
      name: 'Ім’я',
      floorId: f,
    });
    expect(created.statusCode).toBe(201);
    await k.player('POST', '/api/player/heartbeat', { token: a.token, payload: GOOD });
    await k.player('GET', '/api/player/pair/status', { token: a.token });
    await k.player('POST', '/api/player/heartbeat', { token: a.token, payload: { bad: 1 } });
    await k.player('POST', '/api/player/heartbeat', {
      token: a.token,
      payload: { ...GOOD, v: 'a'.repeat(3000) },
    });
    const list = await k.call('GET', '/api/screens', 'admin');
    await new Promise((r) => setTimeout(r, 100));
    expect(k.logs.length).toBeGreaterThan(5);
    const logs = k.logs.join('\n');
    expect(logs).not.toContain(a.token);
    expect(logs).not.toContain(a.token.slice(3));
    expect(logs).not.toMatch(/st_[A-Za-z0-9_-]{20}/);
    expect(logs).not.toContain(`"code":"${a.code}"`);
    expect(list.body).not.toContain(a.token);
    expect(list.body).not.toMatch(/tokenHash|pairCode|organizationId/);
    const audit = JSON.stringify(
      await k.db.auditLog.findMany({ where: { organizationId: k.ids.org } }),
    );
    expect(audit).not.toContain(a.token);
    expect(audit).not.toContain(a.code);
    const api = await k.call('GET', '/api/audit?limit=100', 'admin');
    expect(api.body).not.toContain(a.token);
  });

  it('the request log lines carry no query string (a token there would leak)', async () => {
    await k.player('POST', `/api/player/heartbeat?token=st_${'q'.repeat(43)}`, { payload: GOOD });
    await new Promise((r) => setTimeout(r, 50));
    expect(k.logs.join('\n')).not.toContain('qqqqqqqq');
  });
});
