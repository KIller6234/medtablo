import type { PlayerAlert, PlayerState } from '@medtablo/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OFFLINE_BADGE_AFTER_MS } from '../config.js';
import { tokenTag, type CachedState, type StateCache } from '../offline/store.js';
import type { ApiResult, PlayerApi, StateResult } from './api.js';
import { createPlayerSession, type PlayerEnv, type SessionSnapshot } from './session.js';
import { createTokenStore } from './storage.js';
import { serverNow, setClockOffset } from '../serverClock.js';

const TOKEN = `st_${'a'.repeat(43)}`;
const NOW = Date.parse('2026-01-05T10:00:00Z');
const HOUR = 3_600_000;
const ok = <T>(data: T): ApiResult<T> => ({ ok: true, data });
const down = { ok: false, status: 0, code: null, retryAfterSec: null } as const;

const stateAt = (serverTime: string, name = 'Клініка'): PlayerState => ({
  serverTime,
  organization: { name, subtitle: '', logoUrl: null },
  floor: { number: 1, name: '' },
  look: { theme: 'blue', largeText: false },
  doctors: [],
  languages: [],
  langRotation: { langs: ['uk'], seconds: 15 },
});
/** Saved an hour ago: its `serverTime` is an hour old, the trap of the PLAN. */
const CACHED = stateAt(new Date(NOW - HOUR).toISOString(), 'З кешу');
const FRESH = stateAt(new Date(NOW).toISOString(), 'З мережі');
const paired = () =>
  ok({ status: 'paired' as const, screen: { id: 's1', name: 'Екран', floorId: null } });
const pending = () =>
  ok({ status: 'pending' as const, code: '123456', expiresAt: '2026-01-05T10:15:00.000Z' });

/** In-memory StateCache with the same tag rule as the real one. */
function fakeCache(initial?: { tag: string; rec: CachedState }) {
  let held = initial ?? null;
  const c = {
    held: () => held,
    load: vi.fn<StateCache['load']>(async (tag) => (held && held.tag === tag ? held.rec : null)),
    save: vi.fn<StateCache['save']>(async (tag, rec) => {
      held = { tag, rec };
    }),
    clear: vi.fn<StateCache['clear']>(async () => {
      held = null;
    }),
  };
  return c;
}

function makeApi() {
  return {
    requestPair: vi.fn<PlayerApi['requestPair']>(async () => down),
    pairStatus: vi.fn<PlayerApi['pairStatus']>(async () => down),
    state: vi.fn<PlayerApi['state']>(async () => down as StateResult),
    heartbeat: vi.fn<PlayerApi['heartbeat']>(async () => down),
  };
}

let api: ReturnType<typeof makeApi>;
let store: ReturnType<typeof createTokenStore>;
let snap: SessionSnapshot;
let stop: () => void;
const flush = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

function start(cache: StateCache | null) {
  const session = createPlayerSession({ api, store, cache, makeSocket: null, env: null });
  const unsub = session.subscribe((s) => (snap = s));
  session.start();
  stop = () => {
    unsub();
    session.stop();
  };
}
const cachedRecord = (over: Partial<CachedState> = {}) => ({
  tag: tokenTag(TOKEN),
  rec: { state: CACHED, etag: 'W/"c"', savedAt: NOW - HOUR, ...over },
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  api = makeApi();
  store = createTokenStore(null);
  store.set(TOKEN);
});
afterEach(() => {
  stop?.();
  vi.useRealTimers();
});

describe('cold start without a network', () => {
  it('shows the cached state at once, marked as cache, with the time it is from', async () => {
    start(fakeCache(cachedRecord()));
    await flush();
    expect(snap).toMatchObject({
      phase: 'board',
      source: 'cache',
      offlineSince: NOW - HOUR,
      state: { organization: { name: 'З кешу' } },
    });
  });

  it('keeps showing it while every call fails, and keeps retrying', async () => {
    start(fakeCache(cachedRecord()));
    await flush(120_000);
    expect(snap).toMatchObject({ phase: 'board', source: 'cache' });
    expect(api.pairStatus.mock.calls.length).toBeGreaterThan(1);
  });

  it('flips to network on the first successful state read and saves the new state', async () => {
    const cache = fakeCache(cachedRecord());
    start(cache);
    await flush(1_000);
    api.pairStatus.mockResolvedValue(paired());
    api.state.mockResolvedValue({ ok: true, data: FRESH, etag: 'W/"n"', notModified: false });
    api.heartbeat.mockResolvedValue(ok({ serverTime: FRESH.serverTime }));
    await flush(30_000);
    expect(snap).toMatchObject({
      source: 'network',
      offlineSince: null,
      offline: false,
      state: { organization: { name: 'З мережі' } },
    });
    expect(cache.held()?.rec).toMatchObject({ etag: 'W/"n"', state: FRESH });
  });

  it('a 304 also ends the cache source (the held state was confirmed)', async () => {
    start(fakeCache(cachedRecord()));
    await flush(1_000);
    api.pairStatus.mockResolvedValue(paired());
    api.state.mockResolvedValue({ ok: true, notModified: true });
    await flush(30_000);
    expect(snap).toMatchObject({ source: 'network', offlineSince: null });
  });
});

describe('serverOffset rule (PLAN trap of 4.2)', () => {
  it('a cached state never produces a clock; the offset comes from the first fresh answer', async () => {
    start(fakeCache(cachedRecord()));
    await flush();
    expect(snap.source).toBe('cache');
    expect(snap.clock).toBeUndefined();

    api.pairStatus.mockResolvedValue(paired());
    // The server is 7 s ahead of this device.
    api.state.mockImplementation(async () => ({
      ok: true,
      data: stateAt(new Date(Date.now() + 7_000).toISOString()),
      etag: null,
      notModified: false,
    }));
    await flush(30_000);
    expect(snap.clock?.offsetMs).toBeGreaterThan(6_000);
    expect(snap.clock?.offsetMs).toBeLessThan(8_000);
  });
});

describe('serverOffset without a cap', () => {
  const answer = (serverTime: string) =>
    api.state.mockImplementation(async () => ({
      ok: true,
      data: stateAt(serverTime),
      etag: null,
      notModified: false,
    }));
  it('learns a 3-day skew, ignores a garbage server time, follows a later clock jump', async () => {
    start(fakeCache(cachedRecord()));
    await flush();
    api.pairStatus.mockResolvedValue(paired());
    const DAY = 86_400_000;
    answer(new Date(Date.now() - 3 * DAY).toISOString()); // device is 3 days ahead
    await flush(30_000);
    expect(snap.clock?.offsetMs).toBeLessThan(-3 * DAY + 5_000);
    expect(snap.clock?.offsetMs).toBeGreaterThan(-3 * DAY - 70_000);
    const learned = snap.clock?.offsetMs;
    answer('1999-01-01T00:00:00.000Z'); // garbage: the offset stays
    await flush(30_000);
    expect(snap.clock?.offsetMs).toBe(learned);
    answer(new Date(Date.now() + 2 * DAY).toISOString()); // clock jumped: device now 2 days behind
    await flush(30_000);
    expect(snap.clock?.offsetMs).toBeGreaterThan(2 * DAY - 70_000);
  });
});

describe('who may see which cache', () => {
  it('loads with the fingerprint of the stored token, never the token', async () => {
    const cache = fakeCache(cachedRecord());
    start(cache);
    await flush();
    expect(cache.load).toHaveBeenCalledWith(tokenTag(TOKEN));
  });

  it('shows nothing from a record saved for another token (re-pairing)', async () => {
    start(fakeCache({ ...cachedRecord(), tag: tokenTag(`st_${'b'.repeat(43)}`) }));
    await flush();
    expect(snap).toMatchObject({ phase: 'loading', state: null });
    expect(snap.source).toBeUndefined();
  });

  it('a first start without a token does not read the cache', async () => {
    store.clear();
    const cache = fakeCache(cachedRecord());
    api.requestPair.mockResolvedValue(
      ok({ code: '111222', token: TOKEN, expiresAt: '2026-01-05T10:15:00.000Z', pollSec: 5 }),
    );
    start(cache);
    await flush();
    expect(cache.load).not.toHaveBeenCalled();
    expect(snap.phase).toBe('pairing');
  });

  it('an expired record (the store returns nothing): no schedule, the "no connection" state', async () => {
    start(fakeCache());
    await flush();
    expect(snap).toMatchObject({ phase: 'loading', state: null, offline: true });
  });

  it('a revoked token clears the cache and the state', async () => {
    const cache = fakeCache(cachedRecord());
    start(cache);
    await flush();
    api.pairStatus.mockResolvedValue({
      ok: false,
      status: 401,
      code: 'invalid_screen_token',
      retryAfterSec: null,
    });
    api.requestPair.mockResolvedValue(
      ok({ code: '999000', token: `st_${'c'.repeat(43)}`, expiresAt: 'x', pollSec: 5 }),
    );
    await flush(30_000);
    expect(cache.clear).toHaveBeenCalled();
    expect(cache.held()).toBeNull();
    expect(snap).toMatchObject({ phase: 'pairing', state: null, offlineSince: null });
    expect(snap.source).toBeUndefined();
  });

  it('a status of "pending" (screen unbound) drops the cached schedule', async () => {
    const cache = fakeCache(cachedRecord());
    start(cache);
    await flush();
    api.pairStatus.mockResolvedValue(pending());
    await flush(30_000);
    expect(cache.held()).toBeNull();
    expect(snap).toMatchObject({ phase: 'pairing', state: null, code: '123456' });
  });
});

describe('races and a broken store', () => {
  it('a slow cache never overwrites a state that already came from the network', async () => {
    let release!: (v: CachedState | null) => void;
    const slow = fakeCache();
    slow.load.mockImplementation(() => new Promise((r) => (release = r)));
    api.pairStatus.mockResolvedValue(paired());
    api.state.mockResolvedValue({ ok: true, data: FRESH, etag: null, notModified: false });
    api.heartbeat.mockResolvedValue(ok({ serverTime: FRESH.serverTime }));
    start(slow);
    await flush();
    expect(snap.source).toBe('network');
    release({ state: CACHED, etag: null, savedAt: NOW - HOUR });
    await flush();
    expect(snap).toMatchObject({
      source: 'network',
      state: { organization: { name: 'З мережі' } },
    });
  });

  it('a cache that rejects or hangs does not stop the normal flow', async () => {
    const broken = fakeCache();
    broken.load.mockImplementation(() => new Promise(() => {}));
    broken.save.mockRejectedValue(new Error('quota'));
    broken.clear.mockRejectedValue(new Error('x'));
    api.pairStatus.mockResolvedValue(paired());
    api.state.mockResolvedValue({ ok: true, data: FRESH, etag: null, notModified: false });
    api.heartbeat.mockResolvedValue(ok({ serverTime: FRESH.serverTime }));
    start(broken);
    await flush(1_000);
    expect(snap).toMatchObject({ phase: 'board', source: 'network' });
  });

  it('works with no cache at all (no IndexedDB)', async () => {
    api.pairStatus.mockResolvedValue(paired());
    api.state.mockResolvedValue({ ok: true, data: FRESH, etag: null, notModified: false });
    api.heartbeat.mockResolvedValue(ok({ serverTime: FRESH.serverTime }));
    start(null);
    await flush(1_000);
    expect(snap).toMatchObject({ phase: 'board', source: 'network' });
  });
});

describe('saving while online', () => {
  const online = () => {
    api.pairStatus.mockResolvedValue(paired());
    api.state.mockResolvedValue({ ok: true, data: FRESH, etag: 'W/"1"', notModified: false });
    api.heartbeat.mockResolvedValue(ok({ serverTime: FRESH.serverTime }));
  };

  it('saves the state it got, with the token fingerprint and the device time', async () => {
    online();
    const cache = fakeCache();
    start(cache);
    await flush(1_000);
    expect(cache.save).toHaveBeenCalledWith(tokenTag(TOKEN), {
      state: FRESH,
      etag: 'W/"1"',
      savedAt: NOW,
      offsetMs: 0,
    });
  });

  it('a 304 refreshes savedAt at most once a minute', async () => {
    online();
    const cache = fakeCache();
    start(cache);
    await flush(1_000);
    api.state.mockResolvedValue({ ok: true, notModified: true });
    cache.save.mockClear();
    await flush(30_000 * 1 + 1); // one 30 s poll, within the minute of the first save
    expect(cache.save).not.toHaveBeenCalled();
    await flush(60_000);
    expect(cache.save).toHaveBeenCalled();
    expect(cache.save.mock.calls[0]![1].savedAt).toBeGreaterThan(NOW);
  });
});

describe('the badge while the link is lost', () => {
  it('appears only when the last good read is older than the threshold, and goes on a fresh read', async () => {
    const good = () => {
      api.pairStatus.mockResolvedValue(paired());
      api.state.mockResolvedValue({ ok: true, data: FRESH, etag: 'W/"1"', notModified: false });
      api.heartbeat.mockResolvedValue(ok({ serverTime: FRESH.serverTime }));
    };
    good();
    start(null);
    await flush(1_000);
    const t0 = Date.now();
    api.state.mockResolvedValue(down as StateResult);
    await flush(30_000);
    expect(snap.offline).toBe(true);
    expect(snap.offlineSince).toBeNull(); // a short blip: no badge
    await flush(OFFLINE_BADGE_AFTER_MS);
    expect(snap.offlineSince).toBeGreaterThanOrEqual(t0 - 1_000);
    // The heartbeat of the 30th second still confirmed the board; the state reads failed from then on.
    expect(snap.offlineSince).toBeLessThanOrEqual(t0 + 31_000);
    api.state.mockResolvedValue({ ok: true, notModified: true });
    await flush(60_000);
    expect(snap).toMatchObject({ offline: false, offlineSince: null });
  });
});

describe('the badge on a real disconnect (no failed read ever happens)', () => {
  function fakeEnv() {
    const fns: Record<string, () => void> = {};
    let online = true;
    const env: PlayerEnv = {
      listen: (e, fn) => {
        fns[e] = fn;
        return () => delete fns[e];
      },
      visible: () => true,
      online: () => online,
    };
    return {
      env,
      go(on: boolean) {
        online = on;
        fns[on ? 'online' : 'offline']?.();
      },
    };
  }
  const healthy = () => {
    api.pairStatus.mockResolvedValue(paired());
    api.state.mockResolvedValue({ ok: true, data: FRESH, etag: 'W/"1"', notModified: false });
    api.heartbeat.mockResolvedValue(ok({ serverTime: FRESH.serverTime }));
  };
  function startWith(env: PlayerEnv) {
    const session = createPlayerSession({ api, store, cache: null, makeSocket: null, env });
    const unsub = session.subscribe((s) => (snap = s));
    session.start();
    stop = () => {
      unsub();
      session.stop();
    };
  }

  it('the browser "offline" event pauses every read; after the threshold the badge shows anyway', async () => {
    healthy();
    const { env, go } = fakeEnv();
    startWith(env);
    await flush(1_000);
    const t0 = Date.now();
    go(false);
    api.heartbeat.mockResolvedValue(down);
    await flush(OFFLINE_BADGE_AFTER_MS - 5_000);
    expect(snap.offlineSince).toBeNull();
    await flush(35_000);
    expect(snap.offlineSince).toBeGreaterThanOrEqual(t0 - 31_000);
    expect(snap.offlineSince).toBeLessThanOrEqual(t0);
    go(true);
    api.heartbeat.mockResolvedValue(ok({ serverTime: FRESH.serverTime }));
    await flush(10_000);
    expect(snap).toMatchObject({ offlineSince: null, offline: false, source: 'network' });
  });

  it('a good heartbeat while reads are paused by "offline" resumes them (a missed online event)', async () => {
    healthy();
    const { env, go } = fakeEnv();
    startWith(env);
    await flush(1_000);
    go(false); // reads pause; the 'online' event never comes
    const before = api.state.mock.calls.length;
    await flush(65_000); // heartbeats keep succeeding
    expect(api.state.mock.calls.length).toBeGreaterThan(before);
    expect(snap).toMatchObject({ offlineSince: null, source: 'network' });
  });

  it('a link that dies silently (no events, no errors) shows the badge too', async () => {
    healthy();
    const { env } = fakeEnv();
    startWith(env);
    await flush(1_000);
    api.heartbeat.mockImplementation(() => new Promise(() => {})); // half-open: nothing ever answers
    api.state.mockImplementation(() => new Promise(() => {}));
    await flush(OFFLINE_BADGE_AFTER_MS + 40_000);
    expect(snap.offlineSince).not.toBeNull();
  });

  it('a healthy board with a quiet socket (30 s heartbeats ok, no state reads) never shows it', async () => {
    healthy();
    const { env } = fakeEnv();
    startWith(env);
    await flush(1_000);
    await flush(20 * 60_000);
    expect(snap.offlineSince).toBeNull();
  });
});

describe('an alert in a cached state (ADR 0012 section 5)', () => {
  const alert: PlayerAlert = {
    level: 'red',
    since: new Date(NOW - 2 * HOUR).toISOString(),
    source: 'api',
    data: true,
    oblast: 11,
    map: 'N'.repeat(27),
    clearedAt: null,
    siren: true,
    sirenSeconds: 30,
    showMap: true,
  };
  const withAlert = (savedAgoMs: number) =>
    cachedRecord({ state: { ...CACHED, alert }, savedAt: NOW - savedAgoMs });

  it('older than 30 minutes: the alert is dropped, the schedule stays', async () => {
    const { tag, rec } = withAlert(31 * 60_000);
    start(fakeCache({ tag, rec: rec as CachedState }));
    await flush();
    expect(snap.state).toMatchObject({ organization: { name: 'З кешу' } });
    expect(snap.state?.alert).toBeUndefined();
  });

  it('within 30 minutes: kept (the siren is a 6.x concern and never starts from a cache)', async () => {
    const { tag, rec } = withAlert(10 * 60_000);
    start(fakeCache({ tag, rec: rec as CachedState }));
    await flush();
    expect(snap.state?.alert?.level).toBe('red');
  });

  it('saved "in the future" (wrong clock): the alert is dropped', async () => {
    const { tag, rec } = withAlert(-10 * 60_000);
    start(fakeCache({ tag, rec: rec as CachedState }));
    await flush();
    expect(snap.state?.alert).toBeUndefined();
  });
});

describe('server clock survives a restart (R1.6)', () => {
  it('a cold start offline uses the saved offset, not the cached serverTime and not 0', async () => {
    start(fakeCache(cachedRecord({ offsetMs: -3 * HOUR })));
    await flush();
    expect(snap.clock).toEqual({ offsetMs: -3 * HOUR });
    expect(serverNow()).toBe(Date.now() - 3 * HOUR);
  });
  it('no saved offset (older record): no clock, the device time is used', async () => {
    setClockOffset(0);
    start(fakeCache(cachedRecord()));
    await flush();
    expect(snap.clock).toBeUndefined();
  });
  it('a fresh answer saves its offset with the state', async () => {
    const cache = fakeCache(cachedRecord());
    start(cache);
    await flush(1_000);
    api.pairStatus.mockResolvedValue(paired());
    api.state.mockResolvedValue({
      ok: true,
      data: { ...FRESH, serverTime: new Date(NOW - 2 * HOUR).toISOString() },
      etag: 'W/"n"',
      notModified: false,
    });
    await flush(30_000);
    expect(cache.held()?.rec.offsetMs).toBeCloseTo(-2 * HOUR, -5);
  });
});
