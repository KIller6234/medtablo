import { SCREEN_LIMITS, type PlayerState } from '@medtablo/shared';
import {
  BACKOFF_MAX_MS,
  BACKOFF_START_MS,
  CLIENT_KIND,
  HEARTBEAT_MS,
  PLAYER_VERSION,
  STATE_REFRESH_MS,
} from '../config.js';
import type { ApiResult, PlayerApi } from './api.js';
import { shareState } from './share.js';
import type { TokenStore } from './storage.js';

export interface SessionSnapshot {
  /** `loading`: nothing known yet (first status call, or the server is unreachable). */
  phase: 'loading' | 'pairing' | 'board';
  code: string | null;
  state: PlayerState | null;
  /** The last call did not reach the server. */
  offline: boolean;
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
}

const MAX_RETRY_AFTER_MS = 300_000;
const DAY_SEC = 86_400;

/**
 * The player's life cycle (ADR 0005): no token -> request a code -> poll status -> paired ->
 * schedule + heartbeat. The token is cleared ONLY by `401 invalid_screen_token` or a status of
 * `unknown`, never by network errors, 429 or 5xx. Every async step checks its generation, so
 * `stop()` and a restart of the flow cancel whatever is still in flight.
 */
export function createPlayerSession({ api, store, now = Date.now }: Deps): PlayerSession {
  const listeners = new Set<(s: SessionSnapshot) => void>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let gen = 0;
  let snap: SessionSnapshot = { phase: 'loading', code: null, state: null, offline: false };
  let stateAt: number | null = null;
  let stateFailing = false;

  const set = (patch: Partial<SessionSnapshot>) => {
    snap = { ...snap, ...patch };
    for (const l of listeners) l(snap);
  };
  const cancel = (): number => {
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
    await boardTick(g, token);
  }

  /** One 30 s round: schedule first (so the heartbeat can report `stale`), then the heartbeat. */
  async function boardTick(g: number, token: string): Promise<void> {
    const st = await api.state(token);
    if (g !== gen) return;
    if (st.ok) {
      stateAt = now();
      stateFailing = false;
      set({ state: shareState(snap.state, st.data), offline: false });
    } else if (revoked(st)) {
      return relapse();
    } else {
      stateFailing = true;
      set({ offline: st.status === 0 });
    }

    const age =
      stateAt === null ? undefined : Math.min(DAY_SEC, Math.floor((now() - stateAt) / 1000));
    const hb = await api.heartbeat(token, {
      v: PLAYER_VERSION,
      mode: stateFailing ? 'stale' : 'schedule',
      client: CLIENT_KIND,
      ...(stateFailing && age !== undefined ? { stateAgeSec: age } : {}),
    });
    if (g !== gen) return;
    if (!hb.ok) {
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
    later(g, Math.min(HEARTBEAT_MS, STATE_REFRESH_MS), () => boardTick(g, token));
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
