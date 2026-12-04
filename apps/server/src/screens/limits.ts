import { SCREEN_LIMITS } from '@medtablo/shared';

/** Throttles of the pairing endpoints (ADR 0005 section 2). Overridable in tests. */
export interface ScreenLimits {
  /** pair/request per IP key per minute. */
  ipPerMin: number;
  /** Live (unexpired, unused) codes per IP key. */
  ipLive: number;
  /** Live codes in the whole process. */
  globalLive: number;
  /** pair/request per minute, all callers together. */
  globalPerMin: number;
  /** pair/status per token per minute. */
  statusPerMin: number;
  /** pair/status calls per IP per minute that did not match any token (garbage). */
  statusUnknownPerMin: number;
  /** Heartbeats per token per minute (a player sends 2). */
  heartbeatPerMin: number;
  /** Heartbeats per IP per minute whose token was not known and failed the lookup. */
  heartbeatUnknownPerMin: number;
  /** The same, all callers together: a flood from many IPs is stopped before the database. */
  heartbeatUnknownGlobalPerMin: number;
  /** GET /api/player/state per token per minute (a player asks every 30 s, more after a change notification). */
  statePerMin: number;
  /** Failed code entries per admin user within `userWindowMs`. */
  userFails: number;
  userWindowMs: number;
  /** Failed code entries per organization within `orgWindowMs`. */
  orgFails: number;
  orgWindowMs: number;
}

export const DEFAULT_LIMITS: ScreenLimits = {
  // Sized for the NAT of one hospital (20+ screens behind one address); see ADR 0005 Amendments.
  ipPerMin: 20,
  ipLive: 30,
  globalLive: 1000,
  globalPerMin: 120,
  statusPerMin: 30,
  statusUnknownPerMin: 120,
  heartbeatPerMin: 30,
  // ADR 0012: a burst after edits + the 30 s poll + the safety poll; the client keeps >= 2 s between fetches.
  statePerMin: 120,
  heartbeatUnknownPerMin: 60,
  heartbeatUnknownGlobalPerMin: 600,
  userFails: 5,
  userWindowMs: 15 * 60_000,
  orgFails: 20,
  orgWindowMs: 60 * 60_000,
};

export const MINUTE_MS = 60_000;
export const PAIR_TTL_MS = SCREEN_LIMITS.pairTtlMs;

export interface ScreensOptions {
  limits?: Partial<ScreenLimits>;
}
