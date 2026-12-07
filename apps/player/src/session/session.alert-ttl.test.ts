import { ALERT_CACHE_TTL_MS, NO_ALERT, type PlayerState } from '@medtablo/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tokenTag, type CachedState, type StateCache } from '../offline/store.js';
import type { ApiResult, PlayerApi, StateResult } from './api.js';
import { createPlayerSession, type SessionSnapshot } from './session.js';
import { createTokenStore } from './storage.js';

const TOKEN = `st_${'a'.repeat(43)}`;
const NOW = Date.parse('2026-01-05T10:00:00Z');
const MIN = 60_000;
const down = { ok: false, status: 0, code: null, retryAfterSec: null } as const;
const ok = <T>(data: T): ApiResult<T> => ({ ok: true, data });
const RED = { ...NO_ALERT, level: 'red' as const, since: new Date(NOW).toISOString(), oblast: 10 };
const STATE: PlayerState = {
  serverTime: new Date(NOW).toISOString(),
  organization: { name: 'Клініка', subtitle: '', logoUrl: null },
  floor: { number: 1, name: '' },
  look: { theme: 'blue', largeText: false },
  doctors: [],
  languages: [],
  langRotation: { langs: ['uk'], seconds: 15 },
  alert: RED,
};
const fresh = (): StateResult => ({ ok: true, data: STATE, etag: 'W/"1"', notModified: false });

let api: {
  requestPair: ReturnType<typeof vi.fn<PlayerApi['requestPair']>>;
  pairStatus: ReturnType<typeof vi.fn<PlayerApi['pairStatus']>>;
  state: ReturnType<typeof vi.fn<PlayerApi['state']>>;
  heartbeat: ReturnType<typeof vi.fn<PlayerApi['heartbeat']>>;
};
let snap: SessionSnapshot;
let stop: (() => void) | undefined;
const flush = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

function start(cache: StateCache | null = null) {
  const store = createTokenStore(null);
  store.set(TOKEN);
  const session = createPlayerSession({ api, store, cache, makeSocket: null, env: null });
  const unsub = session.subscribe((s) => (snap = s));
  session.start();
  stop = () => {
    unsub();
    session.stop();
  };
}
function cached(savedAt: number): StateCache {
  const rec: CachedState = { state: STATE, etag: 'W/"1"', savedAt };
  return {
    load: async (tag) => (tag === tokenTag(TOKEN) ? rec : null),
    save: async () => undefined,
    clear: async () => undefined,
  };
}
const online = () => {
  api.pairStatus.mockResolvedValue(
    ok({ status: 'paired' as const, screen: { id: 's', name: 'Екран', floorId: null } }),
  );
  api.heartbeat.mockResolvedValue(ok({ serverTime: new Date().toISOString() }));
};
const offline = () => {
  api.pairStatus.mockResolvedValue(down);
  api.state.mockResolvedValue(down);
  api.heartbeat.mockResolvedValue(down);
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  api = {
    requestPair: vi.fn<PlayerApi['requestPair']>(async () => down),
    pairStatus: vi.fn<PlayerApi['pairStatus']>(async () => down),
    state: vi.fn<PlayerApi['state']>(async () => down),
    heartbeat: vi.fn<PlayerApi['heartbeat']>(async () => down),
  };
});
afterEach(() => {
  stop?.();
  stop = undefined;
  vi.useRealTimers();
});

describe('an alert on a running board that lost the connection', () => {
  it('stays up to 30 min after the last confirmation, then is dropped (no "clear")', async () => {
    online();
    api.state.mockResolvedValue(fresh());
    start();
    await flush(1_000);
    offline();
    await flush(ALERT_CACHE_TTL_MS - 2_000);
    expect(snap.state?.alert?.level).toBe('red');
    await flush(5_000);
    expect(snap.state).not.toBeNull();
    expect(snap.state?.alert).toBeUndefined();
    expect(snap.offlineSince).not.toBeNull();
  });

  it('expires too when only the state reads fail (the heartbeat answers)', async () => {
    online();
    api.state.mockResolvedValue(fresh());
    start();
    await flush(1_000);
    api.state.mockResolvedValue(down);
    await flush(ALERT_CACHE_TTL_MS + 2 * MIN + 5_000);
    expect(snap.state?.alert).toBeUndefined();
  });

  it('is kept for hours while the server confirms it (304 and heartbeats)', async () => {
    online();
    api.state.mockResolvedValueOnce(fresh()).mockResolvedValue({ ok: true, notModified: true });
    start();
    await flush(3 * 60 * MIN);
    expect(snap.state?.alert?.level).toBe('red');
  });

  it('forgets the ETag, so the next successful read brings the alert back', async () => {
    online();
    api.state.mockResolvedValue(fresh());
    start();
    await flush(1_000);
    offline();
    await flush(ALERT_CACHE_TTL_MS + 5_000);
    expect(snap.state?.alert).toBeUndefined();
    online();
    // The server's content did not change: it would answer 304 to the old ETag.
    api.state.mockImplementation(async (_t, etag) =>
      etag === 'W/"1"' ? { ok: true, notModified: true } : fresh(),
    );
    await flush(2 * MIN);
    expect(snap.state?.alert?.level).toBe('red');
  });
});

describe('an alert on a board cold-started without the network', () => {
  it('is dropped when the saved state turns 30 min old', async () => {
    start(cached(NOW - 10 * MIN));
    await flush(1_000);
    expect(snap.state?.alert?.level).toBe('red');
    await flush(20 * MIN - 2_000);
    expect(snap.state?.alert?.level).toBe('red');
    await flush(2_000);
    expect(snap.state?.alert).toBeUndefined();
    expect(snap).toMatchObject({ phase: 'board', source: 'cache' });
  });
});
