// Task 9.2: a restarted server has forgotten a running alert and has no feed data until its first
// successful poll. Its "no alert" then means "I do not know", and a board that is showing a real
// alert must not switch to the schedule because of it.
import { ALERT_CACHE_TTL_MS, NO_ALERT, type PlayerAlert, type PlayerState } from '@medtablo/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CachedState, StateCache } from '../offline/store.js';
import type { ApiResult, PlayerApi, StateResult } from './api.js';
import { createPlayerSession, type SessionSnapshot } from './session.js';
import { createTokenStore } from './storage.js';

const TOKEN = `st_${'a'.repeat(43)}`;
const NOW = Date.parse('2026-01-05T10:00:00Z');
const MIN = 60_000;
const down = { ok: false, status: 0, code: null, retryAfterSec: null } as const;
const ok = <T>(data: T): ApiResult<T> => ({ ok: true, data });

const RED: PlayerAlert = {
  ...NO_ALERT,
  level: 'red',
  since: new Date(NOW).toISOString(),
  data: true,
  oblast: 10,
  map: 'N'.repeat(27),
};
/** What a freshly started server says before its first successful poll. */
const BLIND: PlayerAlert = { ...NO_ALERT, oblast: 10 };
const QUIET: PlayerAlert = { ...BLIND, data: true, map: 'N'.repeat(27) };

const stateWith = (alert: PlayerAlert): PlayerState => ({
  serverTime: new Date(NOW).toISOString(),
  organization: { name: 'Клініка', subtitle: '', logoUrl: null },
  floor: { number: 1, name: '' },
  look: { theme: 'blue', largeText: false },
  doctors: [],
  languages: [],
  langRotation: { langs: ['uk'], seconds: 15 },
  alert,
});

/** A server: answers 304 to the ETag of what it holds now. */
let server: { alert: PlayerAlert; up: boolean; version: number };
const serve = (alert: PlayerAlert) => {
  server.alert = alert;
  server.version++;
};

let api: PlayerApi;
let snap: SessionSnapshot;
let stops: (() => void)[] = [];
const flush = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

function memoryCache(): StateCache & { rec: () => CachedState | null } {
  let held: { tag: string; rec: CachedState } | null = null;
  return {
    load: async (tag) => (held?.tag === tag ? held.rec : null),
    save: async (tag, rec) => void (held = { tag, rec }),
    clear: async () => void (held = null),
    rec: () => held?.rec ?? null,
  };
}

function start(cache: StateCache | null = null) {
  const store = createTokenStore(null);
  store.set(TOKEN);
  const session = createPlayerSession({ api, store, cache, makeSocket: null, env: null });
  const unsub = session.subscribe((s) => (snap = s));
  session.start();
  const stop = () => {
    unsub();
    session.stop();
  };
  stops.push(stop);
  return stop;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  server = { alert: RED, up: true, version: 1 };
  const answer = async (etag: string | null | undefined): Promise<StateResult> => {
    if (!server.up) return down;
    const tag = `W/"${server.version}"`;
    return etag === tag
      ? { ok: true, notModified: true }
      : { ok: true, data: stateWith(server.alert), etag: tag, notModified: false };
  };
  api = {
    requestPair: async () => down,
    pairStatus: async () =>
      server.up
        ? ok({ status: 'paired' as const, screen: { id: 's', name: 'Екран', floorId: null } })
        : down,
    state: (_token, etag) => answer(etag),
    heartbeat: async () => (server.up ? ok({ serverTime: new Date().toISOString() }) : down),
  };
});
afterEach(() => {
  for (const s of stops) s();
  stops = [];
  vi.useRealTimers();
});

describe('a server restart during an alert', () => {
  it('keeps the warning while the restarted server has no data (map says "no data")', async () => {
    start();
    await flush(MIN);
    serve(BLIND);
    await flush(2 * MIN);
    expect(snap.state?.alert).toMatchObject({
      level: 'red',
      since: RED.since,
      data: false,
      map: null,
    });
  });

  it('follows the siren settings of the restarted server while it holds', async () => {
    start();
    await flush(MIN);
    serve({ ...BLIND, siren: false });
    await flush(MIN);
    expect(snap.state?.alert).toMatchObject({ level: 'red', siren: false });
  });

  it('holds no longer than 30 min from the last real confirmation, whatever else answers', async () => {
    start();
    await flush(1_000);
    serve(BLIND);
    await flush(ALERT_CACHE_TTL_MS - 2 * MIN);
    expect(snap.state?.alert?.level).toBe('red');
    await flush(4 * MIN);
    expect(snap.state?.alert?.level ?? 'none').toBe('none');
    await flush(40 * MIN);
    expect(snap.state?.alert?.level ?? 'none').toBe('none');
  });

  it('ends it once the server has data and says there is none', async () => {
    start();
    await flush(MIN);
    serve(BLIND);
    await flush(MIN);
    serve(QUIET);
    await flush(2 * MIN);
    expect(snap.state?.alert?.level).toBe('none');
  });

  it('takes the alert over again when the server sees it, and counts 30 min from there', async () => {
    start();
    await flush(1_000);
    serve(BLIND);
    await flush(20 * MIN);
    serve(RED);
    await flush(2 * MIN);
    expect(snap.state?.alert).toMatchObject({ level: 'red', data: true });
    server.up = false;
    await flush(ALERT_CACHE_TTL_MS - 5 * MIN);
    expect(snap.state?.alert?.level).toBe('red');
  });

  it.each([
    ['a real all-clear (clearedAt)', RED, { ...BLIND, clearedAt: new Date(NOW).toISOString() }],
    ['the region was removed from the settings', RED, { ...BLIND, oblast: null }],
    ['another region was chosen', RED, { ...BLIND, oblast: 3 }],
    ['a test alert (a restart ends a test)', { ...RED, source: 'test' as const }, BLIND],
  ])('does not hold: %s', async (_name, before, after) => {
    server.alert = before;
    start();
    await flush(MIN);
    serve(after);
    await flush(MIN);
    expect(snap.state?.alert?.level).toBe('none');
  });

  it('does not invent an alert on a board that was not showing one', async () => {
    server.alert = QUIET;
    start();
    await flush(MIN);
    serve(BLIND);
    await flush(MIN);
    expect(snap.state?.alert?.level).toBe('none');
  });

  it('survives a page reload, without restarting the 30 min', async () => {
    const cache = memoryCache();
    const stop = start(cache);
    await flush(1_000);
    serve(BLIND);
    await flush(20 * MIN);
    stop();
    start(cache);
    await flush(1_000);
    expect(snap.state?.alert?.level).toBe('red');
    await flush(15 * MIN);
    expect(snap.state?.alert?.level ?? 'none').toBe('none');
  });

  it('survives a reload when the state answer beats a slow IndexedDB', async () => {
    const cache = memoryCache();
    const stop = start(cache);
    await flush(1_000);
    serve(BLIND);
    stop();
    const slow: StateCache = {
      ...cache,
      // Like the real store: the record is read in call order, only the answer is late.
      load: (tag) => {
        const found = cache.load(tag);
        return new Promise((r) => setTimeout(() => r(found), 200));
      },
    };
    start(slow);
    await flush(2_000);
    expect(snap.state?.alert?.level).toBe('red');
    expect(snap.source).toBe('network');
  });
});

// Task 9.2: found by the one-hour outage scenario. A board reloaded without the network waits in the
// status loop, not in the state poll; it must be as quick to return (30 s), not 60 s.
describe('a board reloaded during a long outage', () => {
  it('reads the server within 30 s of its return', async () => {
    const cache = memoryCache();
    const stop = start(cache);
    await flush(1_000);
    stop();
    // Wherever in the retry cycle the link returns.
    for (let ms = 0; ms < MIN; ms += 7_000) {
      server.up = false;
      const stopAgain = start(cache);
      await flush(5 * MIN + ms);
      expect(snap).toMatchObject({ phase: 'board', source: 'cache' });
      server.up = true;
      await flush(30_100);
      expect(snap.source).toBe('network');
      stopAgain();
    }
  });
});
