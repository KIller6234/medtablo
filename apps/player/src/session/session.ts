import { ALERT_CACHE_TTL_MS, SCREEN_LIMITS, type PlayerState } from '@medtablo/shared';
import {
  BACKOFF_MAX_MS,
  BACKOFF_START_MS,
  CACHE_TOUCH_MS,
  appVersion,
  clientKind,
  HEARTBEAT_MS,
  OFFLINE_BADGE_AFTER_MS,
  PLAYER_VERSION,
} from '../config.js';
import { createStateCache, tokenTag, type StateCache } from '../offline/store.js';
import { serverOffset } from '../rotation.js';
import { setClockOffset } from '../serverClock.js';
import { heldAlert } from './alert-hold.js';
import type { ApiResult, PlayerApi } from './api.js';
import { createRealtime, playerWsUrl, type Realtime, type SocketLike } from './realtime.js';
import { shareState } from './share.js';
import { createStateSync, POLL_DOWN_MS, type StateSync } from './state-sync.js';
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
  /**
   * Where `state` came from: `cache` = IndexedDB (cold start without the network; its `serverTime`
   * is old and must not feed the clock), `network` = a fresh 200/304. Absent while there is no state.
   */
  source?: 'cache' | 'network';
  /**
   * Device time (ms) of the state on screen when it is not live: the cache, or the last good read
   * once it is older than the badge threshold while reads fail. `null` = no badge. Only changes on
   * transitions, so a 304 renders nothing.
   */
  offlineSince?: number | null;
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
  /** The last-state store (IndexedDB). `null` = none. Default: IndexedDB when the browser has it. */
  cache?: StateCache | null;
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
  cache = typeof indexedDB === 'undefined' ? null : createStateCache(),
}: Deps): PlayerSession {
  const listeners = new Set<(s: SessionSnapshot) => void>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let gen = 0;
  let snap: SessionSnapshot = { phase: 'loading', code: null, state: null, offline: false };
  let stateAt: number | null = null;
  let stateFailing = false;
  /** Device time of the last state the server confirmed (or the cached record's time at start). */
  let lastOkAt: number | null = null;
  let lastSaveAt = 0;
  /**
   * Last time ANY answer proved the server is reachable and the board current: a state read (200/304)
   * or a heartbeat. The silent-outage timer counts from here, so a healthy board with a quiet socket
   * (state reads only every 5 min) never shows the badge, and a dead link does without a failed read.
   */
  let confirmedAt: number | null = null;
  let badgeTimer: ReturnType<typeof setTimeout> | null = null;
  /** Counts down from the last confirmed state while an alert may be on screen. */
  let alertTimer: ReturnType<typeof setTimeout> | undefined;
  /** The alert on screen is kept although the server does not know it (`heldAlert`). */
  let alertHeld = false;
  /** Device time of the last real confirmation of the alert: the 30 minutes count from it. */
  let alertAt = 0;
  /** The last HTTP call did not reach a working server (no network or 5xx). */
  let serverLost = false;
  let live: { stop(): void; rt: Realtime | null; sync?: StateSync } | null = null;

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
    if (offsetMs === null) return {}; // garbage: keep what we know
    setClockOffset(offsetMs);
    if (snap.clock && Math.abs(snap.clock.offsetMs - offsetMs) < CLOCK_NOISE_MS) return {};
    return { clock: { offsetMs } };
  };
  const learnClock = (serverTime: string | undefined) => set(clockPatch(serverTime));
  /** Show the badge for the last confirmed moment if nothing confirmed the board since (and arm for later). */
  const armBadge = (g: number) => {
    if (badgeTimer) clearTimeout(badgeTimer);
    badgeTimer = null;
    if (confirmedAt === null) return;
    const due = confirmedAt + OFFLINE_BADGE_AFTER_MS - now();
    if (due <= 0) return set({ offlineSince: confirmedAt });
    badgeTimer = setTimeout(() => {
      badgeTimer = null;
      if (g === gen) armBadge(g);
    }, due);
  };
  /**
   * An alert nobody has confirmed for 30 minutes is no longer shown (ADR 0012 section 5), on a
   * running board as on a cold start. Only the block is removed ("clear" is never inferred), and
   * the ETag goes with it so that the next read can bring the alert back. A plain timer, not a
   * wall-clock comparison: an NTP jump must not cut a live alert short.
   */
  const armAlertExpiry = (ms: number) => {
    clearTimeout(alertTimer);
    alertTimer = setTimeout(() => {
      alertHeld = false;
      const { alert, ...rest } = snap.state ?? {};
      if (!alert || alert.level === 'none') return;
      set({ state: rest as PlayerState });
      live?.sync?.forget();
    }, ms);
  };
  const confirm = (g: number) => {
    confirmedAt = now();
    armBadge(g);
    // A held alert was not confirmed by this answer: its 30 minutes keep running.
    if (alertHeld) return;
    alertAt = now();
    armAlertExpiry(ALERT_CACHE_TTL_MS);
  };
  /** Over HTTP the server is back: a socket waiting out a long back-off need not wait any more. */
  const reached = () => {
    if (!serverLost) return;
    serverLost = false;
    live?.rt?.reachable();
  };
  const missed = (status: number) => {
    if (status === 0 || status >= 500) serverLost = true;
  };
  const cancel = (): number => {
    if (badgeTimer) clearTimeout(badgeTimer);
    badgeTimer = null;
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
  const delay = (
    r: Extract<ApiResult<unknown>, { ok: false }>,
    attempt: number,
    maxMs = BACKOFF_MAX_MS,
  ) =>
    r.retryAfterSec !== null
      ? Math.min(r.retryAfterSec * 1000, MAX_RETRY_AFTER_MS)
      : Math.min(BACKOFF_START_MS * 2 ** attempt, maxMs);
  const revoked = (r: Extract<ApiResult<unknown>, { ok: false }>) =>
    r.status === 401 && r.code === 'invalid_screen_token';

  /** Cache calls never throw by contract; a rejecting double must not break the flow either. */
  const quietly = (p: Promise<unknown> | undefined) => void p?.catch(() => undefined);
  const dropState = (): Partial<SessionSnapshot> => {
    lastOkAt = confirmedAt = null;
    clearTimeout(alertTimer);
    alertHeld = false;
    return { state: null, offlineSince: null };
  };

  /** The token is gone (revoked/unknown): forget it and ask for a new code. */
  function relapse(): void {
    confirmedAt = null;
    store.clear();
    quietly(cache?.clear());
    stateAt = null;
    stateFailing = false;
    set({ ...dropState(), phase: 'loading', code: null, source: undefined });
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
      // A paired board waits here after a reload without the network (an alert may be on by the
      // time the link returns), so it retries no more rarely than the state poll does.
      later(g, delay(r, attempt, POLL_DOWN_MS), () => checkStatus(g, token, attempt + 1));
      return;
    }
    set({ offline: false });
    const s = r.data;
    if (s.status === 'unknown') return relapse();
    if (s.status === 'pending') {
      // A code again: this screen is no longer bound, whatever was saved for it is not its own.
      quietly(cache?.clear());
      set({ ...dropState(), phase: 'pairing', code: s.code, source: undefined });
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
    let heldEtag: string | null = null;
    /** Write the held state (after a 200, or a throttled refresh of `savedAt` after a 304). */
    const save = (tk: string, etag: string | null) => {
      heldEtag = etag;
      const state = snap.state;
      if (!cache || !state) return;
      lastSaveAt = now();
      quietly(
        cache.save(tokenTag(tk), {
          state,
          etag,
          savedAt: lastSaveAt,
          ...(alertHeld ? { alertAt } : {}),
          ...(snap.clock ? { offsetMs: snap.clock.offsetMs } : {}),
        }),
      );
    };
    const sync: StateSync = createStateSync({
      random,
      now,
      fetchState: (etag) => api.state(token, etag),
      onState(state, etag) {
        // Only a network answer reaches here: it alone feeds the clock and the saved record.
        const held = heldAlert(snap.state?.alert, state.alert);
        alertHeld = held !== null;
        const next = held ? { ...state, alert: held } : state;
        set({ state: shareState(snap.state, next), ...clockPatch(state.serverTime) });
        save(token, etag);
      },
      onFresh() {
        stateAt = lastOkAt = now();
        stateFailing = false;
        set({ offline: false, source: 'network', offlineSince: null });
        confirm(g);
        reached();
        if (now() - lastSaveAt >= CACHE_TOUCH_MS) save(token, heldEtag);
      },
      onFailure(r) {
        missed(r.status);
        stateFailing = true;
        // The badge waits until the last good read is old enough: one failed poll is not an outage.
        const old = lastOkAt !== null && now() - lastOkAt >= OFFLINE_BADGE_AFTER_MS;
        set({ offline: r.status === 0, ...(old ? { offlineSince: lastOkAt } : {}) });
      },
      onRevoked: relapse,
    });
    const offs: (() => void)[] = [];
    live = {
      sync,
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
        env.listen('offline', () => {
          sync.setOnline(false);
          // Reads are paused now, so no failure will ever report it: the timer decides (or now).
          armBadge(g);
        }),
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
      client: clientKind(),
      ...(appVersion() ? { appVersion: appVersion()! } : {}),
      ...(stateFailing && age !== undefined ? { stateAgeSec: age } : {}),
    });
    if (g !== gen) return;
    if (hb.ok) {
      learnClock(hb.data.serverTime);
      // Only a board whose state is current counts: after a failed state read the badge rule above decides.
      if (!stateFailing && snap.source === 'network') confirm(g);
      // The server answers, so the network is back even if the browser's `online` event was missed.
      live?.sync?.setOnline(true);
      reached();
    } else {
      if (revoked(hb)) return relapse();
      missed(hb.status);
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

  /**
   * Cold start with a token: show the saved state while the first network calls are in flight
   * (ADR 0012 section 5). It is applied only if nothing newer arrived and the token still matches
   * (the store compares the fingerprint). `serverTime` of a cached state never reaches the clock.
   */
  async function showCached(g: number, token: string): Promise<void> {
    if (!cache) return;
    const rec = await cache.load(tokenTag(token)).catch(() => null);
    if (!rec || g !== gen) return;
    // An alert from the cache is trusted for 30 minutes only (ADR 0012 section 5); a `savedAt` ahead of
    // the clock has an unknown age. A dropped alert shows the schedule; "clear" is never inferred.
    const since = rec.alertAt ?? rec.savedAt;
    const age = now() - since;
    const { alert: cachedAlert, ...rest } = rec.state;
    const alert = age >= 0 && age <= ALERT_CACHE_TTL_MS ? cachedAlert : undefined;
    if (snap.state) {
      // The network was faster than IndexedDB. Only a warning the server does not know about
      // (a restart) is taken from the saved state.
      const held = heldAlert(alert, snap.state.alert);
      if (!held) return;
      alertHeld = true;
      alertAt = since;
      const state = { ...snap.state, alert: held };
      set({ state });
      armAlertExpiry(ALERT_CACHE_TTL_MS - age);
      quietly(
        cache.save(tokenTag(token), {
          state,
          etag: null,
          savedAt: now(),
          alertAt,
          ...(rec.offsetMs === undefined ? {} : { offsetMs: rec.offsetMs }),
        }),
      );
      return;
    }
    if (snap.phase === 'pairing') return;
    lastOkAt = confirmedAt = rec.savedAt;
    alertAt = since;
    const state = (alert ? rec.state : rest) as PlayerState;
    // The offset of the last network answer; the cached `serverTime` itself is never used.
    if (rec.offsetMs !== undefined) setClockOffset(rec.offsetMs);
    set({
      phase: 'board',
      state,
      source: 'cache',
      offlineSince: rec.savedAt,
      ...(rec.offsetMs !== undefined && !snap.clock ? { clock: { offsetMs: rec.offsetMs } } : {}),
    });
    if (state.alert) armAlertExpiry(ALERT_CACHE_TTL_MS - age);
  }

  /** Re-enter the flow from the stored token (pending again, e.g. a re-issued code). */
  function restart(): void {
    const token = store.get();
    const g = cancel();
    if (token) {
      void showCached(g, token);
      void checkStatus(g, token, 0);
    } else void newCode(g, 0);
  }

  return {
    start: restart,
    stop() {
      clearTimeout(alertTimer);
      cancel();
    },
    subscribe(listener) {
      listeners.add(listener);
      listener(snap);
      return () => listeners.delete(listener);
    },
  };
}
