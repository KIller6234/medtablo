import { SCREEN_LIMITS, type PlayerState } from '@medtablo/shared';
import {
  BACKOFF_MAX_MS,
  BACKOFF_START_MS,
  CLIENT_KIND,
  HEARTBEAT_MS,
  PLAYER_VERSION,
} from '../config.js';
import { serverOffset } from '../rotation.js';
import type { ApiResult, PlayerApi } from './api.js';
import { createRealtime, playerWsUrl, type Realtime, type SocketLike } from './realtime.js';
import { shareState } from './share.js';
import { createStateSync, type StateSync } from './state-sync.js';
import type { TokenStore } from './storage.js';

export interface SessionSnapshot {
  /** `loading`: nothing known yet (first status call, or the server is unreachable). */
  phase: 'loading' | 'pairing' | 'board';
  code: string | null;
  state: PlayerState | null;
  /** The last call did not reach the server. */
  offline: boolean;
  /**
   * Server time minus device time, learned ONLY from fresh network answers (200 state, heartbeat),
   * kept out of `state` so a clock reading never rebuilds the schedule (ADR 0012 section 4).
   */
  clock?: { offsetMs: number };
}

/** Browser events the session reacts to (a fake in tests). Each `listen` returns its unsubscribe. */
export interface PlayerEnv {
  listen(event: 'online' | 'offline' | 'visibility', fn: () => void): () => void;
  visible(): boolean;
  online(): boolean;
}

export function browserEnv(): PlayerEnv {
  return {
    listen(event, fn) {
      const [target, name] =
        event === 'visibility'
          ? ([document, 'visibilitychange'] as const)
          : ([window, event] as const);
      target.addEventListener(name, fn);
      return () => target.removeEventListener(name, fn);
    },
    visible: () => document.visibilityState !== 'hidden',
    online: () => navigator.onLine !== false,
  };
}

export interface PlayerSession {
  start(): void;
  stop(): void;
  subscribe(listener: (s: SessionSnapshot) => void): () => void;
}

interface Deps {
  api: PlayerApi;
  store: TokenStore;
  now?: () => number;
  random?: () => number;
  /** Absent = no WebSocket (polling only). Default: the browser `WebSocket` when it exists. */
  makeSocket?: ((url: string) => SocketLike) | null;
  wsUrl?: string;
  env?: PlayerEnv | null;
}

const MAX_RETRY_AFTER_MS = 300_000;
const DAY_SEC = 86_400;
const CLOCK_NOISE_MS = 1_000;

/**
 * The player's life cycle (ADR 0005): no token -> request a code -> poll status -> paired ->
 * schedule + heartbeat. The token is cleared ONLY by `401 invalid_screen_token` or a status of
 * `unknown`, never by network errors, 429 or 5xx. Every async step checks its generation, so
 * `stop()` and a restart of the flow cancel whatever is still in flight.
 */
export function createPlayerSession({
  api,
  store,
  now = Date.now,
  random = Math.random,
  makeSocket = typeof WebSocket === 'undefined'
    ? null
    : (u) => new WebSocket(u) as unknown as SocketLike,
  wsUrl = typeof location === 'undefined' ? '' : playerWsUrl(location),
  env = typeof document === 'undefined' ? null : browserEnv(),
}: Deps): PlayerSession {
  const listeners = new Set<(s: SessionSnapshot) => void>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let gen = 0;
  let snap: SessionSnapshot = { phase: 'loading', code: null, state: null, offline: false };
  let stateAt: number | null = null;
  let stateFailing = false;
  let live: { stop(): void; rt: Realtime | null } | null = null;

  /** Notifies only when something really changed: a 304 or a repeated heartbeat renders nothing. */
  const set = (patch: Partial<SessionSnapshot>) => {
    const keys = Object.keys(patch) as (keyof SessionSnapshot)[];
    if (keys.every((k) => snap[k] === patch[k])) return;
    snap = { ...snap, ...patch };
    for (const l of listeners) l(snap);
  };
  /** A reading of the server clock from a fresh answer; sub-second changes are noise. */
  const clockPatch = (serverTime: string | undefined): Pick<SessionSnapshot, 'clock'> | object => {
    const offsetMs = serverOffset(serverTime, now());
    if (snap.clock && Math.abs(snap.clock.offsetMs - offsetMs) < CLOCK_NOISE_MS) return {};
    return { clock: { offsetMs } };
  };
  const learnClock = (serverTime: string | undefined) => set(clockPatch(serverTime));
  const cancel = (): number => {
    live?.stop();
    live = null;
    for (const t of timers) clearTimeout(t);
    timers.clear();
    return ++gen;
  };
  const later = (g: number, ms: number, fn: () => Promise<void>) => {
    const t = setTimeout(() => {
      timers.delete(t);
      if (g === gen) void fn();
    }, ms);
    timers.add(t);
  };
  const delay = (r: Extract<ApiResult<unknown>, { ok: false }>, attempt: number) =>
    r.retryAfterSec !== null
      ? Math.min(r.retryAfterSec * 1000, MAX_RETRY_AFTER_MS)
      : Math.min(BACKOFF_START_MS * 2 ** attempt, BACKOFF_MAX_MS);
  const revoked = (r: Extract<ApiResult<unknown>, { ok: false }>) =>
    r.status === 401 && r.code === 'invalid_screen_token';

  /** The token is gone (revoked/unknown): forget it and ask for a new code. */
  function relapse(): void {
    store.clear();
    stateAt = null;
    stateFailing = false;
    set({ state: null, phase: 'loading', code: null });
    void newCode(cancel(), 0);
  }

  async function newCode(g: number, attempt: number): Promise<void> {
    const r = await api.requestPair();
    if (g !== gen) return;
    if (!r.ok) {
      set({ offline: r.status === 0 });
      later(g, delay(r, attempt), () => newCode(g, attempt + 1));
      return;
    }
    store.set(r.data.token);
    set({ phase: 'pairing', code: r.data.code, offline: false });
    const token = r.data.token;
    later(g, r.data.pollSec * 1000, () => checkStatus(g, token, 0));
  }

  async function checkStatus(g: number, token: string, attempt: number): Promise<void> {
    const r = await api.pairStatus(token);
    if (g !== gen) return;
    if (!r.ok) {
      if (revoked(r)) return relapse();
      set({ offline: r.status === 0 });
      later(g, delay(r, attempt), () => checkStatus(g, token, attempt + 1));
      return;
    }
    set({ offline: false });
    const s = r.data;
    if (s.status === 'unknown') return relapse();
    if (s.status === 'pending') {
      set({ phase: 'pairing', code: s.code });
      later(g, SCREEN_LIMITS.pairPollSec * 1000, () => checkStatus(g, token, 0));
      return;
    }
    set({ phase: 'board', code: null });
    await startBoard(g, token);
  }

  /**
   * The board: state reads (`state-sync`: socket notifications, ETag, polls), the socket
   * (`realtime`) and the 30 s heartbeat are three independent loops; the socket is only an
   * accelerator, so a failure in it leaves the polling baseline.
   */
  async function startBoard(g: number, token: string): Promise<void> {
    let rt: Realtime | null = null;
    const sync: StateSync = createStateSync({
      random,
      now,
      fetchState: (etag) => api.state(token, etag),
      onState(state) {
        set({ state: shareState(snap.state, state), ...clockPatch(state.serverTime) });
      },
      onFresh() {
        stateAt = now();
        stateFailing = false;
        set({ offline: false });
      },
      onFailure(r) {
        stateFailing = true;
        set({ offline: r.status === 0 });
      },
      onRevoked: relapse,
    });
    const offs: (() => void)[] = [];
    live = {
      get rt() {
        return rt;
      },
      stop() {
        sync.stop();
        rt?.stop();
        for (const off of offs) off();
      },
    };
    await sync.start();
    if (g !== gen) return;
    if (makeSocket && wsUrl) {
      rt = createRealtime({
        url: wsUrl,
        getToken: () => token,
        makeSocket,
        random,
        onUp: () => sync.setSocketUp(true),
        onDown: () => sync.setSocketUp(false),
        // A half-open socket was dropped by the watchdog: do not wait for the next poll.
        onSilent: () => sync.refresh(),
        onVersion: (v) => sync.notify(v),
        onRebind: () => sync.poke(),
        onUnauthorized: () => void confirmRevoked(g, token),
      });
      rt.start();
    }
    if (env) {
      sync.setVisible(env.visible());
      sync.setOnline(env.online());
      offs.push(
        env.listen('visibility', () => {
          sync.setVisible(env.visible());
          // A tab shown after a long time hidden: the socket may have died silently.
          if (env.visible()) rt?.nudge();
        }),
        env.listen('online', () => {
          sync.setOnline(true);
          rt?.nudge();
        }),
        env.listen('offline', () => sync.setOnline(false)),
      );
    }
    await heartbeatTick(g, token);
  }

  /** The socket said "unauthorized": the HTTP answer decides (a spoofed message cannot wipe the token). */
  async function confirmRevoked(g: number, token: string): Promise<void> {
    const r = await api.pairStatus(token);
    if (g !== gen) return;
    if (!r.ok) {
      if (revoked(r)) return relapse();
      live?.rt?.retry();
      return;
    }
    if (r.data.status === 'unknown') return relapse();
    if (r.data.status === 'pending') return restart();
    live?.rt?.retry();
  }

  /** The 30 s heartbeat (liveness, `stale` mode, clock source). */
  async function heartbeatTick(g: number, token: string): Promise<void> {
    const age =
      stateAt === null ? undefined : Math.min(DAY_SEC, Math.floor((now() - stateAt) / 1000));
    const hb = await api.heartbeat(token, {
      v: PLAYER_VERSION,
      mode: stateFailing ? 'stale' : 'schedule',
      client: CLIENT_KIND,
      ...(stateFailing && age !== undefined ? { stateAgeSec: age } : {}),
    });
    if (g !== gen) return;
    if (hb.ok) {
      learnClock(hb.data.serverTime);
    } else {
      if (revoked(hb)) return relapse();
      // 429: after a server restart this process may not know the token yet; the status call
      // puts it back into its known set (ADR 0005 Amendments 14) and tells us if it is revoked.
      if (hb.status === 429) {
        const s = await api.pairStatus(token);
        if (g !== gen) return;
        if (s.ok && s.data.status !== 'paired')
          return s.data.status === 'unknown' ? relapse() : restart();
        if (!s.ok && revoked(s)) return relapse();
      }
    }
    later(g, HEARTBEAT_MS, () => heartbeatTick(g, token));
  }

  /** Re-enter the flow from the stored token (pending again, e.g. a re-issued code). */
  function restart(): void {
    const token = store.get();
    const g = cancel();
    if (token) void checkStatus(g, token, 0);
    else void newCode(g, 0);
  }

  return {
    start: restart,
    stop() {
      cancel();
    },
    subscribe(listener) {
      listeners.add(listener);
      listener(snap);
      return () => listeners.delete(listener);
    },
  };
}
