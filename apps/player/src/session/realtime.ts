import { REALTIME_CLOSE, serverMessageSchema } from '@medtablo/shared';
import { reconnectDelayMs, throttledDelayMs, type Random } from './backoff.js';

/** The subset of the browser `WebSocket` the manager uses (a fake in tests). */
export interface SocketLike {
  send(data: string): void;
  close(code?: number): void;
  onopen: (() => void) | null;
  onmessage: ((e: { data: unknown }) => void) | null;
  onclose: ((e: { code: number }) => void) | null;
  onerror: (() => void) | null;
}

export interface Realtime {
  start(): void;
  stop(): void;
  /**
   * `online` / tab shown: a backed-off socket reconnects within 3 s (spread) instead of waiting;
   * a socket silent for 35 s or stuck connecting for 5 s is replaced.
   */
  nudge(): void;
  /**
   * The server answered over HTTP again after it did not: a backed-off socket reconnects within
   * 3 s (spread). A connected, connecting or throttled socket is left alone.
   */
  reachable(): void;
  /** After a 4401 the owner confirmed the token is still valid: resume with the normal backoff. */
  retry(): void;
}

export interface RealtimeDeps {
  url: string;
  getToken: () => string | null;
  makeSocket: (url: string) => SocketLike;
  random: Random;
  now?: () => number;
  /** Authenticated (`hello` received). */
  onUp: () => void;
  /** An authenticated socket was lost. */
  onDown: () => void;
  /** `hello` / `changed`: the opaque organization version. */
  onVersion: (version: number) => void;
  /**
   * The watchdog abandoned an authenticated socket that went silent (half-open): changes may have
   * been missed, so the owner reads the state once. NOT called for a connect-deadline abandon, a
   * nudge or a normal close.
   */
  onSilent?: () => void;
  /** Close 4000: replaced or re-bound; the owner re-reads the state now. */
  onRebind: () => void;
  /** `revoked` or close 4401: the owner confirms with pairStatus (HTTP is the authority). */
  onUnauthorized: () => void;
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (t: ReturnType<typeof setTimeout>) => void;
}

/** From creating the socket to `hello`: covers CONNECTING (a black-holed SYN) and the auth reply. */
const CONNECT_MS = 10_000;
/**
 * The server sends `tick` every 25 s. A browser cannot see protocol pings, so a half-open socket
 * is only detectable by silence: nothing for this long means dead (two ticks missed, with slack).
 */
const WATCHDOG_MS = 70_000;
const STABLE_MS = 30_000;
/**
 * On `online` / tab shown, a socket silent this long is replaced. Ticks come every 25 s, so 35 s
 * of silence is already one missed tick; right after a sleep/wake or a long hidden tab that means
 * the link may be dead, and replacing a live socket costs only one reconnect.
 */
const SILENT_NUDGE_MS = 35_000;
const STUCK_CONNECTING_MS = 5_000;
/** Resume after `online` is spread over this window (a hospital's screens come back together). */
const NUDGE_MAX_MS = 3_000;
const REBIND_DELAY_MS = 500;
const REBIND_WINDOW_MS = 10_000;
const REBIND_MAX = 3;

/** `ws(s)://<page origin>/ws/player`. No query: the token goes in the first message only. */
export function playerWsUrl(loc: { protocol: string; host: string }): string {
  return `${loc.protocol === 'https:' ? 'wss:' : 'ws:'}//${loc.host}/ws/player`;
}

type Wait = 'idle' | 'connecting' | 'open' | 'backoff' | 'throttled' | 'unauthorized' | 'stopped';

/**
 * One socket with automatic reconnection (ADR 0012 section 4). It carries no data and holds no
 * state beyond counters; every failure ends in a timer, never a loop. It never logs: the token
 * only ever appears in the first frame.
 */
export function createRealtime(d: RealtimeDeps): Realtime {
  const setT = d.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearT = d.clearTimer ?? ((t) => clearTimeout(t));
  const now = d.now ?? Date.now;
  let wait: Wait = 'idle';
  let sock: SocketLike | null = null;
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let timerDue = 0;
  let stableTimer: ReturnType<typeof setTimeout> | null = null;
  let guardTimer: ReturnType<typeof setTimeout> | null = null;
  let authenticated = false;
  let askedUnauthorized = false;
  let rebinds: number[] = [];
  let startedAt = 0;
  let lastMsgAt = 0;

  const clearTimers = () => {
    for (const t of [timer, stableTimer, guardTimer]) if (t) clearT(t);
    timer = stableTimer = guardTimer = null;
  };
  const detach = () => {
    const s = sock;
    sock = null;
    if (!s) return;
    s.onopen = s.onmessage = s.onclose = null;
    // Not null: `ws` emits 'error' ASYNCHRONOUSLY when a CONNECTING socket is closed, and an
    // 'error' event with no listener is an uncaught exception.
    s.onerror = () => {};
    try {
      s.close(1000);
    } catch {
      /* already closed */
    }
  };
  const safe = (fn: () => void) => {
    try {
      fn();
    } catch {
      /* a failing listener must not break the connection */
    }
  };

  function schedule(kind: 'backoff' | 'throttled', ms: number): void {
    if (timer) clearT(timer);
    wait = kind;
    timerDue = now() + ms;
    timer = setT(() => {
      timer = null;
      connect();
    }, ms);
  }

  function failed(): void {
    const ms = reconnectDelayMs(attempt, d.random);
    attempt++;
    schedule('backoff', ms);
  }

  function connect(): void {
    if (wait === 'stopped') return;
    const token = d.getToken();
    if (!token) return failed();
    wait = 'connecting';
    authenticated = false;
    let s: SocketLike;
    try {
      s = d.makeSocket(d.url);
    } catch {
      return failed();
    }
    sock = s;
    startedAt = lastMsgAt = now();
    armGuard(CONNECT_MS);
    s.onopen = () => {
      if (sock !== s) return;
      s.send(JSON.stringify({ type: 'auth', token }));
    };
    s.onmessage = (e) => {
      if (sock !== s || typeof e.data !== 'string') return;
      let json: unknown;
      try {
        json = JSON.parse(e.data);
      } catch {
        return;
      }
      const m = serverMessageSchema.safeParse(json);
      if (!m.success) return;
      if (m.data.type === 'revoked') return unauthorized();
      if (authenticated) {
        lastMsgAt = now();
        armGuard(WATCHDOG_MS);
      }
      if (m.data.type === 'hello' && !authenticated) {
        authenticated = true;
        wait = 'open';
        lastMsgAt = now();
        armGuard(WATCHDOG_MS);
        stableTimer = setT(() => {
          stableTimer = null;
          attempt = 0;
        }, STABLE_MS);
        safe(d.onUp);
      }
      if (authenticated) {
        const v = m.data.version;
        safe(() => d.onVersion(v));
      }
    };
    s.onerror = () => {
      /* the close event follows and decides */
    };
    s.onclose = (e) => {
      if (sock !== s) return;
      sock = null;
      gone(e.code, false);
    };
  }

  /** (Re)start the single guard timer: connect deadline before `hello`, watchdog after it. */
  function armGuard(ms: number): void {
    if (guardTimer) clearT(guardTimer);
    guardTimer = setT(() => {
      guardTimer = null;
      // A timer that fires late (device sleep/wake) may find messages that were queued meanwhile:
      // judge by the last message time, and re-arm for the remainder instead of abandoning.
      const since = now() - (authenticated ? lastMsgAt : startedAt);
      const left = (authenticated ? WATCHDOG_MS : CONNECT_MS) - since;
      if (sock && left > 0) return armGuard(left);
      // the dead socket may never deliver a close event: do not wait for it
      abandon(false, authenticated);
    }, ms);
  }

  /** Drop the current socket without waiting for its close event, then handle it as a loss. */
  function abandon(nudged: boolean, silent = false): void {
    if (!sock) return;
    detach();
    gone(1006, nudged);
    if (silent && d.onSilent) safe(d.onSilent);
  }

  /** The socket is gone (closed by a peer or abandoned by us): decide what comes next. */
  function gone(code: number, nudged: boolean): void {
    clearTimers();
    const wasUp = authenticated;
    authenticated = false;
    if (wasUp) safe(d.onDown);
    if (code === REALTIME_CLOSE.unauthorized) return unauthorized();
    if (code === REALTIME_CLOSE.limit)
      return schedule('throttled', throttledDelayMs(null, d.random));
    if (code === REALTIME_CLOSE.replaced && rebindAllowed()) {
      schedule('backoff', d.random() * REBIND_DELAY_MS);
      return safe(d.onRebind);
    }
    if (nudged) return schedule('backoff', d.random() * NUDGE_MAX_MS);
    failed();
  }

  /** At most 3 immediate reconnects per 10 s, then the normal backoff (two tabs fighting). */
  function rebindAllowed(): boolean {
    const t = now();
    rebinds = rebinds.filter((x) => t - x < REBIND_WINDOW_MS);
    rebinds.push(t);
    return rebinds.length <= REBIND_MAX;
  }

  function unauthorized(): void {
    if (askedUnauthorized) return;
    askedUnauthorized = true;
    const wasUp = authenticated;
    clearTimers();
    detach();
    authenticated = false;
    wait = 'unauthorized';
    if (wasUp) safe(d.onDown);
    safe(d.onUnauthorized);
  }

  /** A backed-off socket comes back after 0-3 s, never later than already planned. */
  function hurry(): void {
    if (wait !== 'backoff') return;
    const ms = d.random() * NUDGE_MAX_MS;
    if (!timer || now() + ms < timerDue) schedule('backoff', ms);
  }

  return {
    start() {
      if (wait !== 'idle') return;
      connect();
    },
    stop() {
      wait = 'stopped';
      clearTimers();
      detach();
    },
    nudge() {
      if (wait === 'backoff') return hurry();
      const quiet = now() - (wait === 'open' ? lastMsgAt : startedAt);
      if (wait === 'open' && quiet >= SILENT_NUDGE_MS) abandon(true);
      else if (wait === 'connecting' && quiet >= STUCK_CONNECTING_MS) abandon(true);
    },
    reachable: hurry,
    retry() {
      if (wait !== 'unauthorized') return;
      askedUnauthorized = false;
      failed();
    },
  };
}
