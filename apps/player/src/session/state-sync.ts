import type { PlayerState } from '@medtablo/shared';
import type { StateResult } from './api.js';
import { retryDelayMs, throttledDelayMs, type Random } from './backoff.js';

export interface StateSyncDeps {
  /** One HTTP read with `If-None-Match` (the API client). Must not throw; a throw counts as "no network". */
  fetchState: (etag: string | null) => Promise<StateResult>;
  random: Random;
  now?: () => number;
  /** A fresh body (200). */
  onState: (state: PlayerState, etag: string | null) => void;
  /** The server confirmed the held state (200 or 304). */
  onFresh: () => void;
  /** A failed read (not a revocation): the owner marks the board stale/offline. */
  onFailure: (r: Extract<StateResult, { ok: false }>) => void;
  /** 401 invalid_screen_token. */
  onRevoked: () => void;
}

export interface StateSync {
  /** First read, at once; resolves when it is done. */
  start(): Promise<void>;
  stop(): void;
  /** Opaque version from `hello`/`changed`: a different one means "read again". */
  notify(version: number): void;
  setSocketUp(up: boolean): void;
  /** the `4000` re-read: read now (still coalesced and at least 2 s after the previous one). */
  poke(): void;
  setVisible(visible: boolean): void;
  /** Something may have been missed without a version (a dead socket was dropped): one read after 0-1 s of jitter. */
  refresh(): void;
  /** The owner altered the held state: drop the ETag, so the next read returns the full body. */
  forget(): void;
  /** `offline` pauses every read and timer; `online` reads after a 0-3 s spread and resumes the poll. */
  setOnline(online: boolean): void;
}

export const POLL_DOWN_MS = 30_000;
export const POLL_SAFETY_MS = 300_000;
const MIN_GAP_MS = 2_000;
const NOTIFY_JITTER_MS = 1_000;
/** Resume after `online` / tab shown: spread so a hospital's screens do not read together. */
const RESUME_JITTER_MS = 3_000;

/**
 * When to read `/api/player/state` (ADR 0012 section 4). One request at a time, at least 2 s
 * apart, a notification during a read schedules exactly one follow-up; poll every 30 s only while
 * the socket is down, a 5 minute safety poll while it is up (none in a hidden tab); a failure
 * blocks every read until its back-off has passed or the socket speaks (`hello`/`changed`/`tick`);
 * a 429 is waited out in any case.
 */
export function createStateSync(d: StateSyncDeps): StateSync {
  const now = d.now ?? Date.now;
  let gen = 0;
  let stopped = false;
  let etag: string | null = null;
  let lastVersion: number | null = null;
  let up = false;
  let hidden = false;
  let offline = false;
  let inFlight = false;
  let followUp = false;
  let lastFetchAt = Number.NEGATIVE_INFINITY;
  let blockedUntil = 0;
  /** The part of the block a 429 asked for: a socket message never lifts it. */
  let throttledUntil = 0;
  /** A socket message came while a read was in flight. */
  let told = false;
  let failures = 0;
  let fetchTimer: ReturnType<typeof setTimeout> | null = null;
  let fetchDue = Number.POSITIVE_INFINITY;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;

  const clear = () => {
    if (fetchTimer) clearTimeout(fetchTimer);
    if (pollTimer) clearTimeout(pollTimer);
    fetchTimer = pollTimer = null;
    fetchDue = Number.POSITIVE_INFINITY;
  };

  /** Ask for a read after `delay` ms, never sooner than the gap and the failure block. */
  function request(delay: number): void {
    if (stopped || offline) return;
    if (inFlight) {
      followUp = true;
      return;
    }
    const t = now();
    const due = Math.max(t + delay, lastFetchAt + MIN_GAP_MS, blockedUntil);
    if (fetchTimer && fetchDue <= due) return;
    if (fetchTimer) clearTimeout(fetchTimer);
    fetchDue = due;
    fetchTimer = setTimeout(() => {
      fetchTimer = null;
      fetchDue = Number.POSITIVE_INFINITY;
      void run();
    }, due - t);
  }

  function arm(): void {
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = null;
    if (stopped || inFlight || offline) return;
    // After a failure the retry time is the back-off itself (also in a hidden tab with a socket).
    const interval = failures > 0 ? 0 : up ? (hidden ? null : POLL_SAFETY_MS) : POLL_DOWN_MS;
    if (interval === null) return;
    const wait = Math.max(interval, blockedUntil - now());
    pollTimer = setTimeout(() => {
      pollTimer = null;
      request(0);
    }, wait);
  }

  async function run(): Promise<void> {
    const g = gen;
    inFlight = true;
    followUp = false;
    told = false;
    lastFetchAt = now();
    let r: StateResult;
    try {
      r = await d.fetchState(etag);
    } catch {
      r = { ok: false, status: 0, code: null, retryAfterSec: null };
    }
    inFlight = false;
    if (g !== gen) return;
    if (r.ok) {
      failures = 0;
      blockedUntil = 0;
      if (!r.notModified) {
        etag = r.etag ?? null;
        d.onState(r.data, etag);
      }
      d.onFresh();
    } else if (r.status === 401 && r.code === 'invalid_screen_token') {
      stopped = true;
      clear();
      d.onRevoked();
      return;
    } else {
      const wait =
        r.status === 429 && r.retryAfterSec !== null
          ? throttledDelayMs(r.retryAfterSec, d.random)
          : Math.min(retryDelayMs(failures, d.random), POLL_DOWN_MS);
      failures++;
      blockedUntil = now() + wait;
      throttledUntil = r.status === 429 ? blockedUntil : 0;
      // The server spoke on the socket meanwhile: no long wait after this failure.
      if (told) blockedUntil = Math.max(throttledUntil, now() + d.random() * NOTIFY_JITTER_MS);
      d.onFailure(r);
    }
    if (g !== gen || stopped) return;
    arm();
    if (followUp) request(0);
  }

  return {
    async start() {
      stopped = false;
      await run();
    },
    stop() {
      stopped = true;
      gen++;
      clear();
    },
    notify(version) {
      // While reads fail, even the same version is news: it has not been read yet.
      if (stopped || (version === lastVersion && failures === 0)) return;
      lastVersion = version;
      // The socket delivered, so the server is back: the failure back-off has served its purpose.
      if (inFlight) told = true;
      else if (failures > 0) blockedUntil = throttledUntil;
      request(d.random() * NOTIFY_JITTER_MS);
    },
    setSocketUp(v) {
      if (v === up) return;
      up = v;
      arm();
    },
    refresh() {
      request(d.random() * NOTIFY_JITTER_MS);
    },
    poke() {
      request(0);
    },
    forget() {
      etag = null;
      request(0); // during a read this schedules a follow-up, which no longer sends the old tag
    },
    setOnline(online) {
      if (stopped || offline === !online) return;
      offline = !online;
      if (offline) clear();
      else {
        request(d.random() * RESUME_JITTER_MS);
        arm();
      }
    },
    setVisible(visible) {
      const wasHidden = hidden;
      hidden = !visible;
      // Only a real transition reads (the boot flag does not): hidden -> shown.
      if (visible && wasHidden) request(d.random() * RESUME_JITTER_MS);
      arm();
    },
  };
}
