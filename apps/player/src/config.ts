import { SCREEN_LIMITS } from '@medtablo/shared';

/** Player build version, sent with heartbeats and pairing requests (no free text). */
export const PLAYER_VERSION = '0.1.0';

/** The Android wrapper adds `MedTabloTV` to the user agent; `?client=android` is the same flag by URL. */
export const isAndroidApp = () =>
  /MedTabloTV/.test(navigator.userAgent) ||
  new URLSearchParams(globalThis.location?.search).get('client') === 'android';

export const clientKind = () => (isAndroidApp() ? 'android' : 'browser');

/** Version of the Android app (`MedTabloApp/x` in the user agent); older apps do not send it. */
export const appVersion = () =>
  /\bMedTabloApp\/([A-Za-z0-9._+-]{1,32})(?=\s|$)/.exec(navigator.userAgent)?.[1];

export const TOKEN_KEY = 'medtablo.screenToken';
export const HEARTBEAT_MS = SCREEN_LIMITS.heartbeatIntervalMs;
/** Pairing retries after an error: 5 s doubling up to 60 s (ADR 0005 section 1). */
export const BACKOFF_START_MS = 5_000;
export const BACKOFF_MAX_MS = 60_000;

/** Rows of the schedule per page (the same in every look; the "Великі літери" mode only changes case). */
export const ROWS_PER_PAGE = 7;
export const PAGE_SECONDS = 10;
/** Organization names longer than this get the smaller header font. */
export const LONG_ORG_NAME_CHARS = 60;

/** The "Офлайн з HH:MM" badge shows once the last successful read is this old (a blip shows nothing). */
export const OFFLINE_BADGE_AFTER_MS = 120_000;
/** A 304 refreshes the saved record's `savedAt` at most this often (ADR 0012 section 5). */
export const CACHE_TOUCH_MS = 60_000;
