import type { PlayerState } from '@medtablo/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiResult, PlayerApi } from './api.js';
import { createPlayerSession, type SessionSnapshot } from './session.js';
import { createTokenStore } from './storage.js';

const TOKEN = `st_${'a'.repeat(43)}`;
const TOKEN2 = `st_${'b'.repeat(43)}`;
const ok = <T>(data: T): ApiResult<T> => ({ ok: true, data });
const fail = (status: number, code: string | null = null, retryAfterSec: number | null = null) =>
  ({ ok: false, status, code, retryAfterSec }) as const;

const STATE: PlayerState = {
  serverTime: '2026-01-05T10:00:00.000Z',
  organization: { name: 'Клініка', subtitle: '', logoUrl: null },
  floor: { number: 1, name: '' },
  look: { theme: 'blue', largeText: false },
  doctors: [],
  languages: [],
  langRotation: { langs: ['uk'], seconds: 15 },
};
const pairing = (token = TOKEN, code = '123456') =>
  ok({ code, token, expiresAt: '2026-01-05T10:15:00.000Z', pollSec: 5 });
const pending = (code = '123456') =>
  ok({ status: 'pending' as const, code, expiresAt: '2026-01-05T10:15:00.000Z' });
const paired = () =>
  ok({ status: 'paired' as const, screen: { id: 's1', name: 'Екран', floorId: null } });

function makeApi() {
  const api = {
    requestPair: vi.fn<PlayerApi['requestPair']>(async () => pairing()),
    pairStatus: vi.fn<PlayerApi['pairStatus']>(async () => pending()),
    state: vi.fn<PlayerApi['state']>(async () => ok(STATE)),
    heartbeat: vi.fn<PlayerApi['heartbeat']>(async () => ok({ serverTime: STATE.serverTime })),
  };
  return api;
}

let api: ReturnType<typeof makeApi>;
let store: ReturnType<typeof createTokenStore>;
let snap: SessionSnapshot;
let stop: () => void;

function start() {
  const session = createPlayerSession({ api, store, makeSocket: null, env: null });
  const unsub = session.subscribe((s) => (snap = s));
  session.start();
  stop = () => {
    unsub();
    session.stop();
  };
  return session;
}
const flush = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-01-05T10:00:00Z'));
  api = makeApi();
  store = createTokenStore(null);
});
afterEach(() => {
  stop?.();
  vi.useRealTimers();
});

describe('pairing', () => {
  it('requests a code, stores the token at once and shows the code', async () => {
    start();
    await flush();
    expect(api.requestPair).toHaveBeenCalledTimes(1);
    expect(store.get()).toBe(TOKEN);
    expect(snap).toMatchObject({ phase: 'pairing', code: '123456' });
  });

  it('polls pair/status every pollSec and follows a refreshed code', async () => {
    start();
    await flush();
    api.pairStatus.mockResolvedValueOnce(pending('654321'));
    await flush(5_000);
    expect(api.pairStatus).toHaveBeenCalledWith(TOKEN);
    expect(snap).toMatchObject({ phase: 'pairing', code: '654321' });
  });

  it('after the admin pairs the screen it loads the schedule and starts the heartbeat', async () => {
    start();
    await flush();
    api.pairStatus.mockResolvedValueOnce(paired());
    await flush(5_000);
    expect(snap.phase).toBe('board');
    expect(snap.state).toEqual(STATE);
    expect(api.state).toHaveBeenCalledWith(TOKEN, null);
    expect(api.heartbeat).toHaveBeenCalledWith(TOKEN, {
      v: expect.any(String),
      mode: 'schedule',
      client: 'browser',
    });
    await flush(30_001);
    expect(api.heartbeat).toHaveBeenCalledTimes(2);
    await flush(30_001);
    expect(api.heartbeat).toHaveBeenCalledTimes(3);
  });

  it('asks for a new code when the server forgot the token', async () => {
    store.set(TOKEN);
    api.pairStatus.mockResolvedValueOnce(ok({ status: 'unknown' as const }));
    api.requestPair.mockResolvedValueOnce(pairing(TOKEN2, '222222'));
    start();
    await flush();
    expect(api.requestPair).toHaveBeenCalledTimes(1);
    expect(store.get()).toBe(TOKEN2);
    expect(snap).toMatchObject({ phase: 'pairing', code: '222222' });
  });

  it('after a revoked token the board is replaced by loading until the new code arrives', async () => {
    store.set(TOKEN);
    api.pairStatus.mockResolvedValue(paired());
    start();
    await flush();
    expect(snap.phase).toBe('board');
    let release: (r: ReturnType<typeof pairing>) => void = () => {};
    api.requestPair.mockReturnValueOnce(new Promise((res) => (release = res)));
    api.state.mockResolvedValueOnce(fail(401, 'invalid_screen_token'));
    await flush(30_001);
    expect(snap).toMatchObject({ phase: 'loading', code: null, state: null });
    release(pairing(TOKEN2, '777777'));
    await flush();
    expect(snap).toMatchObject({ phase: 'pairing', code: '777777' });
  });

  it('an already paired token goes straight to the schedule without a new code', async () => {
    store.set(TOKEN);
    api.pairStatus.mockResolvedValueOnce(paired());
    start();
    await flush();
    expect(api.requestPair).not.toHaveBeenCalled();
    expect(snap.phase).toBe('board');
  });

  it('retries with a growing delay when the server is unreachable, keeping the token', async () => {
    store.set(TOKEN);
    api.pairStatus.mockResolvedValue(fail(0));
    start();
    await flush();
    expect(api.pairStatus).toHaveBeenCalledTimes(1);
    await flush(5_000);
    expect(api.pairStatus).toHaveBeenCalledTimes(2);
    await flush(9_000);
    expect(api.pairStatus).toHaveBeenCalledTimes(2); // second delay is 10 s
    await flush(1_000);
    expect(api.pairStatus).toHaveBeenCalledTimes(3);
    expect(store.get()).toBe(TOKEN);
    expect(snap.phase).toBe('loading');
    expect(snap.offline).toBe(true);
  });

  it('honours Retry-After on 429 and keeps the token', async () => {
    store.set(TOKEN);
    api.pairStatus.mockResolvedValueOnce(fail(429, 'rate_limited', 40));
    start();
    await flush();
    await flush(39_000);
    expect(api.pairStatus).toHaveBeenCalledTimes(1);
    api.pairStatus.mockResolvedValueOnce(paired());
    await flush(1_000);
    expect(api.pairStatus).toHaveBeenCalledTimes(2);
    expect(store.get()).toBe(TOKEN);
  });
});

describe('board', () => {
  async function onBoard() {
    store.set(TOKEN);
    api.pairStatus.mockResolvedValueOnce(paired());
    start();
    await flush();
    api.heartbeat.mockClear();
  }

  it('heartbeat 429 calls GET pair/status and keeps the board when still paired', async () => {
    await onBoard();
    api.pairStatus.mockClear();
    api.pairStatus.mockResolvedValueOnce(paired());
    api.heartbeat.mockResolvedValueOnce(fail(429, 'rate_limited', 30));
    await flush(30_001);
    expect(api.pairStatus).toHaveBeenCalledTimes(1);
    expect(api.pairStatus).toHaveBeenCalledWith(TOKEN);
    expect(snap.phase).toBe('board');
    expect(store.get()).toBe(TOKEN);
  });

  it('heartbeat 429 followed by status unknown starts pairing again', async () => {
    await onBoard();
    api.pairStatus.mockResolvedValueOnce(ok({ status: 'unknown' as const }));
    api.requestPair.mockResolvedValueOnce(pairing(TOKEN2, '333333'));
    api.heartbeat.mockResolvedValueOnce(fail(429, 'rate_limited'));
    await flush(30_001);
    expect(snap).toMatchObject({ phase: 'pairing', code: '333333' });
    expect(store.get()).toBe(TOKEN2);
  });

  it('401 invalid_screen_token clears the token and shows a new code', async () => {
    await onBoard();
    api.heartbeat.mockResolvedValueOnce(fail(401, 'invalid_screen_token'));
    api.requestPair.mockResolvedValueOnce(pairing(TOKEN2, '444444'));
    await flush(30_001);
    expect(snap).toMatchObject({ phase: 'pairing', code: '444444' });
    expect(store.get()).toBe(TOKEN2);
  });

  it('a same-content poll keeps the doctors array (no re-render, no re-measure); a changed doctor does not', async () => {
    await onBoard();
    const withDoctor: PlayerState = {
      ...STATE,
      doctors: [
        {
          id: 'd1',
          floorNumber: 1,
          spec: 'Терапевт',
          name: 'Лікар',
          cabinet: '1',
          hours: ['', '', '', '', ''],
          note: '',
          isOff: false,
        },
      ],
    };
    api.state.mockResolvedValueOnce(ok(withDoctor));
    await flush(30_001);
    const before = snap.state!;
    api.state.mockResolvedValueOnce(
      ok({ ...JSON.parse(JSON.stringify(withDoctor)), serverTime: '2030-01-01T00:00:00.000Z' }),
    );
    await flush(30_001);
    expect(snap.state).not.toBe(before);
    expect(snap.state!.serverTime).toBe('2030-01-01T00:00:00.000Z');
    expect(snap.state!.doctors).toBe(before.doctors);
    const changed = JSON.parse(JSON.stringify(withDoctor));
    changed.doctors[0].name = 'Змінений';
    api.state.mockResolvedValueOnce(ok(changed));
    await flush(30_001);
    expect(snap.state!.doctors).not.toBe(before.doctors);
    expect(snap.state!.doctors[0]!.name).toBe('Змінений');
  });

  it('a network error or 5xx never clears the token', async () => {
    await onBoard();
    api.heartbeat.mockResolvedValueOnce(fail(0));
    await flush(30_001);
    api.heartbeat.mockResolvedValueOnce(fail(503, 'internal_error'));
    await flush(30_001);
    expect(store.get()).toBe(TOKEN);
    expect(snap.phase).toBe('board');
  });

  it('refreshes the schedule every 30 s; a failed refresh keeps the old data and reports stale', async () => {
    await onBoard();
    const updated = { ...STATE, organization: { ...STATE.organization, name: 'Нова назва' } };
    api.state.mockResolvedValueOnce(ok(updated));
    await flush(30_001);
    expect(snap.state?.organization.name).toBe('Нова назва');
    api.state.mockResolvedValue(fail(503));
    api.heartbeat.mockClear();
    // State reads and heartbeats are separate loops: the heartbeat reports `stale` once the
    // failure is known (at the latest on the next beat).
    await flush(30_001);
    await flush(30_001);
    expect(snap.state?.organization.name).toBe('Нова назва');
    expect(api.heartbeat).toHaveBeenLastCalledWith(
      TOKEN,
      expect.objectContaining({ mode: 'stale', stateAgeSec: expect.any(Number) }),
    );
  });

  it('state 401 also sends the screen back to pairing', async () => {
    await onBoard();
    api.state.mockResolvedValueOnce(fail(401, 'invalid_screen_token'));
    api.requestPair.mockResolvedValueOnce(pairing(TOKEN2, '555555'));
    await flush(30_001);
    expect(snap).toMatchObject({ phase: 'pairing', code: '555555' });
  });

  it('stop() cancels every timer', async () => {
    await onBoard();
    stop();
    api.heartbeat.mockClear();
    api.state.mockClear();
    await flush(120_000);
    expect(api.heartbeat).not.toHaveBeenCalled();
    expect(api.state).not.toHaveBeenCalled();
  });
});
