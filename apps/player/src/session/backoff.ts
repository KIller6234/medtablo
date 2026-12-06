import { BACKOFF_MAX_MS } from '../config.js';

export type Random = () => number;

const RECONNECT_START_MS = 1_000;
const THROTTLED_BASE_MS = 60_000;
const MAX_RETRY_AFTER_MS = 300_000;
const FETCH_RETRY_START_MS = 5_000;

/**
 * Socket reconnect delay (ADR 0012 section 4). The first retry is spread over 1-5 s (200 boards
 * behind one hospital NAT lose their sockets together when the server restarts); then FULL
 * jitter: uniform in [1 s, min(60 s, 2^n s)]. `random` is injected so tests pin the bounds.
 */
export function reconnectDelayMs(attempt: number, random: Random): number {
  if (attempt <= 0) return RECONNECT_START_MS + random() * 4_000;
  const cap = Math.min(BACKOFF_MAX_MS, RECONNECT_START_MS * 2 ** Math.min(attempt, 20));
  return Math.max(RECONNECT_START_MS, random() * cap);
}

/**
 * After a limit (close 4429, HTTP 429): `Retry-After` (max 5 min) plus 0-25% jitter, or 60 s plus
 * up to 100% jitter when the server gave none. The jitter keeps a hospital's screens, throttled
 * together, from coming back in the same second.
 */
export function throttledDelayMs(retryAfterSec: number | null, random: Random): number {
  if (retryAfterSec !== null) {
    return Math.min(retryAfterSec * 1000, MAX_RETRY_AFTER_MS) * (1 + random() * 0.25);
  }
  return THROTTLED_BASE_MS * (1 + random());
}

/** After a failed state fetch: 5 s doubling to 60 s, jittered between half and the full step. */
export function retryDelayMs(attempt: number, random: Random): number {
  const step = Math.min(BACKOFF_MAX_MS, FETCH_RETRY_START_MS * 2 ** Math.min(attempt, 20));
  return step * (0.5 + random() * 0.5);
}
