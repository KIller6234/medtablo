import { z } from 'zod';
import { ALERT_LEVELS, OBLAST_COUNT, OBLAST_STRING, SIREN_SECONDS } from './level.js';

/**
 * A cached state older than this does not show its alert (ADR 0012 section 5, open question to
 * the customer): the siren never starts from a cache and a "clear" is never inferred from it.
 */
export const ALERT_CACHE_TTL_MS = 30 * 60_000;

/** Test mode (6.6) ends by itself after this long: a forgotten "red test" must not stay on the boards. */
export const ALERT_TEST_MAX_MS = 10 * 60_000;

/** The "ВІДБІЙ ПОВІТРЯНОЇ ТРИВОГИ" screen is shown this long after an alert ended. */
export const ALERT_CLEAR_DISPLAY_MS = 60_000;

/**
 * The alert part of `/api/player/state` (6.1). Everything in it is DATA (it changes only when the
 * server learns something), never a function of the clock, so it can live inside the cached,
 * ETag-hashed body: the alerts service bumps the organization version when it changes.
 * The player decides what to show from `level`, `since`/`clearedAt` and its own corrected clock.
 */
export const playerAlertSchema = z.object({
  /** What the board shows now: none -> schedule. */
  level: z.enum(ALERT_LEVELS),
  /** ISO time the current alert (of this source) began; null while there is none. */
  since: z.string().nullable(),
  /** `test` = started by an admin ("ТЕСТ" mark); `api` = Ukraine Alarm. */
  source: z.enum(['api', 'test']),
  /**
   * false = the alert service has no fresh data (no token, errors): the map says "Немає даних".
   * The schedule keeps working, and a running alert is NOT dropped because of it.
   */
  data: z.boolean(),
  /** The organization's oblast index, null = not configured. */
  oblast: z
    .number()
    .int()
    .min(0)
    .max(OBLAST_COUNT - 1)
    .nullable(),
  /** 27 characters of R/Y/P/N/U (U = no provider data for the slot) for the map; null when there is no data. */
  map: z.string().regex(OBLAST_STRING).nullable(),
  /** When the last alert ended (for the 60 s clear screen); null if none ended since the start. */
  clearedAt: z.string().nullable(),
  /** The siren setting of the organization. */
  siren: z.boolean(),
  /** Length of one siren sound, seconds (10-60); absent in a block cached by an older build = 30. */
  sirenSeconds: z
    .number()
    .int()
    .min(SIREN_SECONDS.min)
    .max(SIREN_SECONDS.max)
    .default(SIREN_SECONDS.default),
  /** Whether the board draws the side map (6.3); absent in a block cached by an older build = true. */
  showMap: z.boolean().default(true),
});
export type PlayerAlert = z.infer<typeof playerAlertSchema>;

/** What a state shows when there is nothing known (no configuration, no data). */
export const NO_ALERT: PlayerAlert = {
  level: 'none',
  since: null,
  source: 'api',
  data: false,
  oblast: null,
  map: null,
  clearedAt: null,
  siren: true,
  sirenSeconds: SIREN_SECONDS.default,
  showMap: true,
};
