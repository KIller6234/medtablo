import { SCREEN_LIMITS } from '@medtablo/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FLUSH_INTERVAL_MS } from './liveness.js';
import { errCode, makeKit, type Kit } from './test-kit.js';

let k: Kit;
beforeAll(async () => {
  k = await makeKit({ prefix: 'scr-hb' });
}, 600_000);
beforeEach(() => k.reset());
afterAll(() => k.close());

const GOOD = { v: '1.0.0', mode: 'schedule', client: 'browser' };
const beat = (token: string, payload: unknown = GOOD) =>
  k.player('POST', '/api/player/heartbeat', { token, payload });
interface Item {
  status: string;
  lastSeenAt: string | null;
  mode: string | null;
  playerVersion: string | null;
  client: string | null;
}
const item = async (): Promise<Item> =>
  ((await k.call('GET', '/api/screens', 'admin')).json() as { items: Item[] }).items[0]!;
const dbSeen = async (id: string) =>
  (await k.db.screen.findUniqueOrThrow({ where: { id } })).lastSeenAt?.getTime() ?? null;

describe('heartbeat', () => {
  it('is accepted, answers with the server time and shows mode/version/client', async () => {
    const s = await k.pairScreen();
    expect((await item()).status).toBe('never');
    const r = await beat(s.token, { ...GOOD, mode: 'alert', stateAgeSec: 12 });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ serverTime: new Date(k.clock.now()).toISOString() });
    expect(r.headers['cache-control']).toBe('no-store');
    expect(await item()).toMatchObject({
      status: 'online',
      mode: 'alert',
      playerVersion: '1.0.0',
      client: 'browser',
      lastSeenAt: new Date(k.clock.now()).toISOString(),
    });
  });

  it('online up to 90 000 ms, offline from 90 001 ms; mode hidden once offline', async () => {
    const s = await k.pairScreen();
    await beat(s.token);
    const seen = k.clock.now();
    k.clock.set(seen + SCREEN_LIMITS.onlineWindowMs - 1);
    expect((await item()).status).toBe('online');
    k.clock.set(seen + SCREEN_LIMITS.onlineWindowMs);
    expect((await item()).status).toBe('online');
    k.clock.set(seen + SCREEN_LIMITS.onlineWindowMs + 1);
    const off = await item();
    expect(off).toMatchObject({ status: 'offline', mode: null, playerVersion: '1.0.0' });
    expect(off.lastSeenAt).toBe(new Date(seen).toISOString());
    await beat(s.token);
    expect((await item()).status).toBe('online');
  });

  it.each([
    ['extra key', { ...GOOD, ip: '1.2.3.4' }],
    ['bad mode', { ...GOOD, mode: 'offline' }],
    ['control char in v', { ...GOOD, v: 'a\u0000b' }],
    ['bidi in v', { ...GOOD, v: '1‮0' }],
    ['v number', { ...GOOD, v: 1 }],
    ['negative age', { ...GOOD, stateAgeSec: -1 }],
    ['huge age', { ...GOOD, stateAgeSec: 86401 }],
    ['float age', { ...GOOD, stateAgeSec: 0.5 }],
    ['client', { ...GOOD, client: 'tv' }],
    ['empty object', {}],
    ['array', []],
    ['null', null],
  ])('rejects %s with 400 and does not touch the status', async (_n, body) => {
    const s = await k.pairScreen();
    const r = await k.player('POST', '/api/player/heartbeat', {
      token: s.token,
      payload: body as object,
    });
    expect(r.statusCode).toBe(400);
    expect(errCode(r)).toBe('validation_error');
    expect((await item()).status).toBe('never');
  });

  it('rejects a body over 1 KiB with 413 before parsing, and bad JSON with 400', async () => {
    const s = await k.pairScreen();
    const big = await beat(s.token, { ...GOOD, v: 'a'.repeat(2000) });
    expect(big.statusCode).toBe(413);
    const bad = await k.app.inject({
      method: 'POST',
      url: '/api/player/heartbeat',
      headers: { authorization: `Bearer ${s.token}`, 'content-type': 'application/json' },
      payload: '{"v":',
    });
    expect(bad.statusCode).toBe(400);
    const request = await k.player('POST', '/api/player/pair/request', {
      payload: { client: 'browser', v: 'a'.repeat(2000) },
    });
    expect(request.statusCode).toBe(413);
  });

  it('a non-JSON content type is refused with 415', async () => {
    const s = await k.pairScreen();
    const r = await k.player('POST', '/api/player/heartbeat', {
      token: s.token,
      payload: 'hello' as never,
    });
    expect(r.statusCode).toBe(415);
  });

  it('401 for no / malformed / unknown token', async () => {
    for (const headers of [
      {},
      { authorization: 'Bearer nope' },
      { authorization: 'Basic abc' },
      { authorization: `Bearer st_${'A'.repeat(43)}` },
      { authorization: `bearer st_${'A'.repeat(43)}` },
    ]) {
      const r = await k.player('POST', '/api/player/heartbeat', { payload: GOOD, headers });
      expect(r.statusCode, JSON.stringify(headers)).toBe(401);
      expect(errCode(r)).toBe('invalid_screen_token');
    }
  });

  it('rejects a screen whose organization is deleted', async () => {
    const s = await k.pairScreen();
    await k.db.organization.update({ where: { id: k.ids.org }, data: { deletedAt: new Date() } });
    try {
      expect((await beat(s.token)).statusCode).toBe(401);
    } finally {
      await k.db.organization.update({ where: { id: k.ids.org }, data: { deletedAt: null } });
    }
  });

  it('is limited per token (429 with Retry-After) and the window resets with the clock', async () => {
    const s = await k.pairScreen();
    for (let i = 0; i < 30; i++) expect((await beat(s.token)).statusCode).toBe(200);
    const r = await beat(s.token);
    expect(r.statusCode).toBe(429);
    expect(r.headers['retry-after']).toBe('60');
    k.clock.advance(60_000);
    expect((await beat(s.token)).statusCode).toBe(200);
  });
});

describe('lastSeenAt writes are throttled', () => {
  it('writes the first beat, skips the next ones for 120 s, writes again after', async () => {
    const s = await k.pairScreen();
    expect(await dbSeen(s.id)).toBeNull();
    await beat(s.token);
    const first = k.clock.now();
    expect(await dbSeen(s.id)).toBe(first);
    for (let i = 1; i <= 3; i++) {
      k.clock.advance(SCREEN_LIMITS.heartbeatIntervalMs);
      await beat(s.token);
    }
    expect(k.clock.now() - first).toBe(90_000);
    expect(await dbSeen(s.id)).toBe(first); // 30/60/90 s: no database write
    k.clock.advance(SCREEN_LIMITS.heartbeatIntervalMs);
    await beat(s.token);
    expect(k.clock.now() - first).toBe(FLUSH_INTERVAL_MS);
    expect(await dbSeen(s.id)).toBe(k.clock.now());
  });

  it('writes at once when the screen comes back from offline', async () => {
    const s = await k.pairScreen();
    await beat(s.token);
    k.clock.advance(SCREEN_LIMITS.onlineWindowMs + 1_000);
    await beat(s.token);
    expect(await dbSeen(s.id)).toBe(k.clock.now());
  });

  it('flushes the newest value on shutdown', async () => {
    const s = await k.pairScreen();
    await beat(s.token);
    k.clock.advance(30_000);
    await beat(s.token);
    const latest = k.clock.now();
    expect(await dbSeen(s.id)).not.toBe(latest);
    // A second app on the same database stands in for the process that is shutting down.
    const k2 = await makeKit({ prefix: 'scr-hb', shared: k, clock: k.clock });
    const t = await k2.pairScreen('x');
    await k2.player('POST', '/api/player/heartbeat', { token: t.token, payload: GOOD });
    k.clock.advance(30_000);
    await k2.player('POST', '/api/player/heartbeat', { token: t.token, payload: GOOD });
    expect(await dbSeen(t.id)).not.toBe(k.clock.now());
    await k2.app.close();
    expect(await dbSeen(t.id)).toBe(k.clock.now());
  });

  it('after a restart the list falls back to lastSeenAt from the database', async () => {
    const s = await k.pairScreen();
    await beat(s.token);
    const seen = k.clock.now();
    k.clock.advance(20_000);
    const k2 = await makeKit({ prefix: 'scr-hb', shared: k, clock: k.clock });
    try {
      const list = (await k2.call('GET', '/api/screens', 'admin')).json() as { items: Item[] };
      expect(list.items[0]).toMatchObject({
        status: 'online',
        mode: null,
        playerVersion: null,
        lastSeenAt: new Date(seen).toISOString(),
      });
      k.clock.advance(SCREEN_LIMITS.onlineWindowMs);
      const later = (await k2.call('GET', '/api/screens', 'admin')).json() as { items: Item[] };
      expect(later.items[0]!.status).toBe('offline');
    } finally {
      await k2.app.close();
    }
  });
});
