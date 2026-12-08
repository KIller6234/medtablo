import type { PlayerState } from '@medtablo/shared';
import { REALTIME_CLOSE } from '@medtablo/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiResult, PlayerApi, StateResult } from './api.js';
import type { SocketLike } from './realtime.js';
import { createPlayerSession, type PlayerEnv, type SessionSnapshot } from './session.js';
import { createTokenStore } from './storage.js';

const TOKEN = `st_${'a'.repeat(43)}`;
const ok = <T>(data: T): ApiResult<T> => ({ ok: true, data });
const STATE: PlayerState = {
  serverTime: '2026-01-05T10:00:00.000Z',
  organization: { name: 'Клініка', subtitle: '', logoUrl: null },
  floor: { number: 1, name: '' },
  look: { theme: 'blue', largeText: false },
  doctors: [],
  languages: [],
  langRotation: { langs: ['uk'], seconds: 15 },
};
const fresh = (state: PlayerState = STATE, etag = 'W/"1"'): StateResult => ({
  ok: true,
  data: state,
  etag,
});
const NOT_MODIFIED: StateResult = { ok: true, notModified: true };

class FakeSocket implements SocketLike {
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  closedBy: number | null = null;
  constructor(readonly url: string) {}
  send() {}
  close(code?: number) {
    this.closedBy = code ?? 0;
  }
  hello(version: number) {
    this.onopen?.();
    this.say({ type: 'hello', v: 1, version });
  }
  say(m: unknown) {
    this.onmessage?.({ data: JSON.stringify(m) });
  }
  drop(code: number) {
    this.onclose?.({ code });
  }
}

let api: {
  requestPair: ReturnType<typeof vi.fn<PlayerApi['requestPair']>>;
  pairStatus: ReturnType<typeof vi.fn<PlayerApi['pairStatus']>>;
  state: ReturnType<typeof vi.fn<PlayerApi['state']>>;
  heartbeat: ReturnType<typeof vi.fn<PlayerApi['heartbeat']>>;
};
let sockets: FakeSocket[];
let snaps: SessionSnapshot[];
let handlers: Record<string, () => void>;
let visible: boolean;
let session: ReturnType<typeof createPlayerSession>;
let unsub: () => void;

const env: PlayerEnv = {
  listen(event, fn) {
    handlers[event] = fn;
    return () => delete handlers[event];
  },
  visible: () => visible,
  online: () => true,
};
const flush = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const sock = () => sockets[sockets.length - 1]!;
/** Let time pass with a healthy server: a `tick` every 25 s keeps the watchdog quiet. */
async function quiet(ms: number, version = 7) {
  for (let left = ms; left > 0; left -= 25_000) {
    await flush(Math.min(25_000, left));
    sock().say({ type: 'tick', version });
  }
}
const last = () => snaps[snaps.length - 1]!;

async function onBoard(random: () => number = () => 0) {
  session = createPlayerSession({
    api,
    store,
    env,
    random,
    wsUrl: 'wss://x.test/ws/player',
    makeSocket: (u) => {
      const s = new FakeSocket(u);
      sockets.push(s);
      return s;
    },
  });
  unsub = session.subscribe((s) => snaps.push(s));
  session.start();
  await flush();
}
let store: ReturnType<typeof createTokenStore>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-01-05T10:00:00Z'));
  sockets = [];
  snaps = [];
  handlers = {};
  visible = true;
  store = createTokenStore(null);
  store.set(TOKEN);
  api = {
    requestPair: vi.fn(async () =>
      ok({ code: '222222', token: TOKEN, expiresAt: '2026-01-05T10:15:00.000Z', pollSec: 5 }),
    ),
    pairStatus: vi.fn(async () =>
      ok({ status: 'paired' as const, screen: { id: 's1', name: 'Екран', floorId: null } }),
    ),
    // The server's clock agrees with the device's (offset 0) unless a test says otherwise.
    state: vi.fn(async () => fresh({ ...STATE, serverTime: new Date().toISOString() })),
    heartbeat: vi.fn(async () => ok({ serverTime: new Date().toISOString() })),
  };
});
afterEach(() => {
  unsub?.();
  session?.stop();
  vi.useRealTimers();
});

describe('realtime wiring', () => {
  it('opens one socket after the first read; the token is not in the URL', async () => {
    await onBoard();
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.url).toBe('wss://x.test/ws/player');
    expect(last().state).toEqual(STATE);
  });

  it('socket up: no 30 s poll; a changed version re-reads with If-None-Match and shows the change', async () => {
    await onBoard();
    sock().hello(7);
    await flush(100);
    // hello with a version we have not seen: one conditional read (304 here)
    api.state.mockResolvedValue(NOT_MODIFIED);
    await flush(3_000);
    api.state.mockClear();
    await quiet(120_000); // ticks with the version we already have read nothing
    expect(api.state).not.toHaveBeenCalled();
    expect(sockets).toHaveLength(1);

    const changed = { ...STATE, organization: { ...STATE.organization, name: 'Нова' } };
    api.state.mockResolvedValueOnce(fresh(changed, 'W/"2"'));
    sock().say({ type: 'changed', version: 8 });
    await flush(2_600);
    expect(api.state).toHaveBeenCalledWith(TOKEN, 'W/"1"');
    expect(last().state?.organization.name).toBe('Нова');
  });

  it('the same version again does not read the state', async () => {
    await onBoard();
    sock().hello(7);
    await flush(3_000);
    api.state.mockClear();
    sock().say({ type: 'changed', version: 7 });
    await flush(5_000);
    expect(api.state).not.toHaveBeenCalled();
  });

  it('a 304 does not notify the UI at all (no render)', async () => {
    await onBoard();
    sock().hello(7);
    await flush(3_000);
    api.state.mockResolvedValue(NOT_MODIFIED);
    const n = snaps.length;
    sock().say({ type: 'changed', version: 8 });
    await flush(3_000);
    expect(api.state).toHaveBeenLastCalledWith(TOKEN, 'W/"1"');
    expect(snaps.length).toBe(n);
  });

  it('socket down: back to the 30 s poll', async () => {
    await onBoard();
    sock().hello(7);
    await flush(3_000);
    sock().drop(1006);
    api.state.mockClear();
    api.state.mockResolvedValue(NOT_MODIFIED);
    await flush(31_000);
    expect(api.state).toHaveBeenCalledTimes(1);
    expect(api.state).toHaveBeenCalledWith(TOKEN, 'W/"1"');
  });

  it('4000 (re-bound) re-reads the state and reconnects', async () => {
    await onBoard();
    sock().hello(7);
    await flush(3_000);
    api.state.mockClear();
    api.state.mockResolvedValue(NOT_MODIFIED);
    sock().drop(REALTIME_CLOSE.replaced);
    await flush(3_000);
    expect(api.state).toHaveBeenCalledTimes(1);
    expect(sockets).toHaveLength(2);
  });

  it('4401 with pairStatus unknown sends the screen back to pairing', async () => {
    await onBoard();
    sock().hello(7);
    api.pairStatus.mockResolvedValueOnce(ok({ status: 'unknown' as const }));
    api.requestPair.mockResolvedValueOnce(
      ok({ code: '999999', token: `st_${'b'.repeat(43)}`, expiresAt: 'x', pollSec: 5 }),
    );
    sock().drop(REALTIME_CLOSE.unauthorized);
    await flush();
    expect(last()).toMatchObject({ phase: 'pairing', code: '999999', state: null });
  });

  it('`revoked` while pairStatus still says paired keeps the token and the board', async () => {
    await onBoard();
    sock().hello(7);
    sock().say({ type: 'revoked' });
    await flush();
    expect(store.get()).toBe(TOKEN);
    expect(last().phase).toBe('board');
    await flush(10_000);
    expect(sockets).toHaveLength(2); // retried with backoff (attempt 0, random 0: 1 s)
  });

  it('4429 keeps the board, waits 60 s before the next socket', async () => {
    await onBoard();
    sock().hello(7);
    sock().drop(REALTIME_CLOSE.limit);
    await flush(59_000);
    expect(sockets).toHaveLength(1);
    await flush(1_001); // random 0: exactly 60 s
    expect(sockets).toHaveLength(2);
    expect(store.get()).toBe(TOKEN);
  });

  it('online re-reads after the 0-3 s spread; offline pauses reads', async () => {
    await onBoard();
    sock().drop(1006);
    handlers.offline!();
    // Really offline: heartbeats fail too (a good one would resume the reads, see session.offline.test).
    const hb = api.heartbeat.getMockImplementation();
    api.heartbeat.mockResolvedValue({ ok: false, status: 0, code: null, retryAfterSec: null });
    api.state.mockClear();
    await flush(120_000);
    expect(api.state).not.toHaveBeenCalled();
    if (hb) api.heartbeat.mockImplementation(hb);
    handlers.online!();
    await flush(600);
    expect(api.state).toHaveBeenCalledTimes(1);
  });
});

describe('half-open socket', () => {
  it('a `tick` with a newer version is a cheap resync: one conditional read', async () => {
    await onBoard();
    sock().hello(7);
    await flush(3_000);
    api.state.mockClear();
    api.state.mockResolvedValue(NOT_MODIFIED);
    sock().say({ type: 'tick', version: 9 });
    await flush(2_000);
    expect(api.state).toHaveBeenCalledTimes(1);
    expect(api.state).toHaveBeenCalledWith(TOKEN, 'W/"1"');
  });

  it('a socket that goes silent is abandoned after 70 s, one read now, then the 30 s poll', async () => {
    await onBoard();
    sock().hello(7);
    await flush(3_000);
    api.state.mockClear();
    api.state.mockResolvedValue(NOT_MODIFIED);
    await flush(70_000);
    expect(sockets[0]!.closedBy).toBe(1000);
    await flush(1_001);
    expect(sockets).toHaveLength(2); // a new one is being tried (attempt 0, random 0: 1 s)
    expect(api.state).toHaveBeenCalledTimes(1); // the refresh read
    await flush(30_000);
    expect(api.state).toHaveBeenCalledTimes(2); // then the 30 s poll (the new socket is not up)
  });

  it('a watchdog abandon reads the state once (a missed edit does not wait for the 30 s poll)', async () => {
    await onBoard();
    sock().hello(7);
    await quiet(50_000); // ticks keep it alive; the last one at 50 s
    api.state.mockClear();
    const edited = { ...STATE, organization: { ...STATE.organization, name: 'Пропущено' } };
    api.state.mockResolvedValue(fresh(edited, 'W/"2"'));
    await flush(70_001); // the server went away: no more ticks
    expect(sockets[0]!.closedBy).toBe(1000);
    await flush(1_001); // 0-1000 ms jitter (random 0)
    expect(api.state).toHaveBeenCalledTimes(1);
    expect(api.state).toHaveBeenCalledWith(TOKEN, 'W/"1"');
    expect(last().state?.organization.name).toBe('Пропущено');
    api.state.mockResolvedValue(NOT_MODIFIED);
    await flush(28_000); // the poll armed at the drop was replaced by the one after this read
    expect(api.state).toHaveBeenCalledTimes(1);
    await flush(3_000);
    expect(api.state).toHaveBeenCalledTimes(2);
  });

  it('a connect-deadline abandon does not read the state', async () => {
    await onBoard();
    api.state.mockClear();
    await flush(10_001); // the socket never opened
    expect(sockets[0]!.closedBy).toBe(1000);
    await flush(5_000);
    expect(api.state).not.toHaveBeenCalled();
  });

  it('a tab shown again replaces a socket that was silent for a long time', async () => {
    await onBoard();
    sock().hello(7);
    visible = false;
    handlers.visibility!();
    await flush(36_000);
    visible = true;
    handlers.visibility!();
    expect(sockets[0]!.closedBy).toBe(1000);
    await flush(3_001);
    expect(sockets).toHaveLength(2);
  });
});

describe('clock', () => {
  it('comes from the fresh answer, outside the state; a heartbeat updates it', async () => {
    const skewed = { ...STATE, serverTime: '2026-01-05T10:00:05.000Z' };
    api.state.mockResolvedValue(fresh(skewed));
    api.heartbeat.mockResolvedValue(ok({ serverTime: '2026-01-05T10:00:05.000Z' }));
    await onBoard();
    expect(last().clock?.offsetMs).toBe(5_000);
    api.state.mockResolvedValue(NOT_MODIFIED);
    api.heartbeat.mockResolvedValue(ok({ serverTime: '2026-01-05T10:00:41.000Z' }));
    await flush(30_001);
    expect(last().clock?.offsetMs).toBe(11_000);
  });

  it('jitter below a second does not produce a new snapshot', async () => {
    await onBoard();
    sock().hello(1);
    await flush(3_000);
    const n = snaps.length;
    api.heartbeat.mockImplementation(async () =>
      ok({ serverTime: new Date(Date.now() + 400).toISOString() }),
    );
    await flush(30_001);
    expect(snaps.length).toBe(n);
  });

  it('a 304 leaves the clock alone (no serverTime on it)', async () => {
    await onBoard();
    const before = last().clock;
    api.state.mockResolvedValue(NOT_MODIFIED);
    sock().hello(2);
    await flush(3_000);
    expect(last().clock).toBe(before);
  });
});

describe('teardown', () => {
  it('stop closes the socket and leaves no timers, listeners or later calls', async () => {
    await onBoard();
    sock().hello(7);
    await flush(3_000);
    const s = sock();
    session.stop();
    expect(s.closedBy).toBe(1000);
    expect(Object.keys(handlers)).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    api.state.mockClear();
    api.heartbeat.mockClear();
    await flush(600_000);
    expect(api.state).not.toHaveBeenCalled();
    expect(api.heartbeat).not.toHaveBeenCalled();
    expect(sockets).toHaveLength(1);
  });

  it('a relapse (revoked via HTTP) tears the old board down', async () => {
    await onBoard();
    sock().hello(7);
    const s = sock();
    api.state.mockResolvedValueOnce({
      ok: false,
      status: 401,
      code: 'invalid_screen_token',
      retryAfterSec: null,
    });
    api.requestPair.mockReturnValueOnce(new Promise(() => {}));
    handlers.online!();
    await flush(3_000);
    expect(s.closedBy).toBe(1000);
    expect(store.get()).toBeNull();
    expect(Object.keys(handlers)).toEqual([]);
  });
});

describe('edge cases', () => {
  it('the online event brings a backed-off socket back within 3 s instead of waiting', async () => {
    await onBoard();
    sock().hello(7);
    await flush(3_000);
    sock().drop(1006); // backoff: with random 0 the plain delay is 1 s
    expect(sockets).toHaveLength(1);
    handlers.online!(); // nudge: spread 0-3 s, with random 0 -> at once
    await flush(5);
    expect(sockets).toHaveLength(2);
  });

  it('the tab-shown event also brings a backed-off socket back', async () => {
    await onBoard();
    sock().hello(7);
    await flush(3_000);
    sock().drop(1006);
    handlers.visibility!();
    await flush(5);
    expect(sockets).toHaveLength(2);
  });
});

// Task 9.2 (finding of 9.1): after a long outage the socket sits in a back-off of up to 60 s. As
// soon as the board reaches the server over HTTP again, the socket must come back at once.
describe('the socket after an outage', () => {
  const DOWN = { ok: false, status: 0, code: null, retryAfterSec: null } as const;
  const BAD_GATEWAY = { ok: false, status: 502, code: null, retryAfterSec: null } as const;

  /** Refuse every socket until the back-off has grown to its ceiling (random 1 = full delay). */
  async function longOutage(failure: typeof DOWN | typeof BAD_GATEWAY) {
    await onBoard(() => 1);
    sock().hello(7);
    await flush(3_000);
    api.state.mockResolvedValue(failure);
    api.heartbeat.mockResolvedValue(failure);
    for (let left = 600_000; left > 0; left -= 100) {
      if (sock().closedBy === null) sock().drop(1006);
      await flush(100);
    }
    // Right after a refusal: the next attempt by itself is a minute away.
    const n = sockets.length;
    while (sockets.length === n) await flush(100);
    sock().drop(1006);
  }
  const serverBack = () => {
    api.state.mockResolvedValue(NOT_MODIFIED);
    api.heartbeat.mockImplementation(async () => ok({ serverTime: new Date().toISOString() }));
  };

  it.each([
    ['no network', DOWN],
    ['502 while the server restarts', BAD_GATEWAY],
  ])(
    'comes back within the next poll + 3 s, not at the end of the back-off (%s)',
    async (_n, f) => {
      await longOutage(f);
      const n = sockets.length;
      serverBack();
      await flush(33_100);
      expect(sockets.length).toBe(n + 1);
    },
  );

  it('a refused socket on a healthy server is not hurried by every heartbeat', async () => {
    await onBoard(() => 1);
    sock().hello(7);
    await flush(3_000);
    for (let left = 600_000; left > 0; left -= 100) {
      if (sock().closedBy === null) sock().drop(1006);
      await flush(100);
    }
    const n = sockets.length;
    for (let left = 600_000; left > 0; left -= 100) {
      await flush(100);
      sock().drop(1006);
    }
    // The back-off alone: one attempt per 60 s.
    expect(sockets.length - n).toBeLessThanOrEqual(10);
  });
});
