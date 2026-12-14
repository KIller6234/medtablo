import { serverNow } from '../serverClock.js';
import { CLINIC_TZ, zonedFormat } from '../board/schedule.js';

/** The quiet window of the clinic: 03:00 to 05:00 Kyiv time. */
export const WINDOW_START_SEC = 3 * 3_600;
export const WINDOW_LENGTH_SEC = 2 * 3_600;
/** Not quiet (an alert) or offline: look again after this long. */
export const RETRY_MS = 10 * 60_000;
/** Retries for a postponed reload stop at 07:00 Kyiv; after that it waits for the next night (no mid-workday reload). */
export const RETRY_UNTIL_SEC = 7 * 3_600;
/** One reload per night: a second one within this long is skipped (a new page draws a new random moment). */
export const MIN_GAP_MS = 20 * 3_600_000;
export const LAST_RELOAD_KEY = 'medtablo.lastNightlyReload';

/** Seconds since midnight in Kyiv (never throws: an old WebView without `Europe/Kyiv` uses the EET/EEST rule). */
export function kyivSeconds(ms: number): number {
  const [h, m, sec] = zonedFormat(new Date(ms), CLINIC_TZ, 'en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  })
    .split(':')
    .map(Number);
  return (h ?? 0) * 3_600 + (m ?? 0) * 60 + (sec ?? 0);
}

/**
 * Milliseconds until a random moment of the next 03:00-05:00 Kyiv window (today's if it has not
 * started or the random moment is still ahead, else tomorrow's). `random` in [0, 1) spreads a
 * hospital's boards over the two hours.
 */
export function msUntilReload(nowMs: number, random: number): number {
  const target = WINDOW_START_SEC + Math.floor(random * WINDOW_LENGTH_SEC);
  let delta = target - kyivSeconds(nowMs);
  if (delta <= 0) delta += 86_400;
  return delta * 1_000;
}

export interface NightlyDeps {
  /** Server time: decides the night window. */
  now(): number;
  /** Device time: only for the "last reload" marker, which must survive a lost server offset. */
  deviceNow(): number;
  random(): number;
  /** The admin switch (default on): off = skip tonight, look again at the next night. */
  enabled?(): boolean;
  /** False while an alert is on screen (6.x wires it). */
  quiet(): boolean;
  /** False while the device has no network: a reload without a network and without a worker is a blank page. */
  online(): boolean;
  reload(): void;
  /** Device time of the last nightly reload (persisted: a reload loses every variable). */
  lastReloadAt(): number | null;
  markReload(ms: number): void;
  setTimeout(fn: () => void, ms: number): () => void;
}

/**
 * Every board reloads once a night inside the window (ADR 0012 section 5): a new `index.html` (and so a
 * new build) is picked up even where no service worker runs, and the memory of a weak TV box is freed.
 * Returns the cancel function.
 */
export function scheduleNightlyReload(d: NightlyDeps): () => void {
  let cancel = () => undefined as void;
  const arm = (ms: number) => {
    cancel = d.setTimeout(() => {
      // The timer was armed with the clock of that moment (maybe before the server offset arrived).
      const sec = kyivSeconds(d.now());
      const night = sec >= WINDOW_START_SEC && sec < RETRY_UNTIL_SEC;
      const last = d.lastReloadAt();
      if (!night) arm(msUntilReload(d.now(), d.random()));
      else if (d.enabled && !d.enabled()) arm(msUntilReload(d.now(), d.random()) + MIN_GAP_MS);
      else if (last !== null && Math.abs(d.deviceNow() - last) < MIN_GAP_MS)
        arm(msUntilReload(d.now(), d.random()) + MIN_GAP_MS);
      else if (d.quiet() && d.online()) {
        d.markReload(d.deviceNow());
        d.reload();
      } else arm(RETRY_MS); // postponed (alert, offline): look again soon
    }, ms);
  };
  arm(msUntilReload(d.now(), d.random()));
  return () => cancel();
}

/** Kyiv calendar date `YYYY-MM-DD` of an instant. */
const kyivDate = (ms: number): string =>
  zonedFormat(new Date(ms), CLINIC_TZ, 'en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });

/**
 * A number in [0, 1) that is the same for a screen on one Kyiv day (FNV-1a of seed and date): a
 * reloaded page picks the same minute, and a hospital's boards spread over the window.
 */
export function stableRandom(seed: string, day: string): number {
  let h = 0x811c9dc5;
  for (const ch of `${seed}|${day}`) {
    h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193) >>> 0;
  }
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0;
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39) >>> 0;
  return ((h ^ (h >>> 15)) >>> 0) / 4_294_967_296;
}

export function browserNightlyDeps(
  quiet: () => boolean = () => true,
  enabled: () => boolean = () => true,
  seed?: string,
): NightlyDeps {
  return {
    now: serverNow,
    deviceNow: Date.now,
    random: seed === undefined ? Math.random : () => stableRandom(seed, kyivDate(serverNow())),
    quiet,
    enabled,
    online: () => navigator.onLine !== false,
    reload: () => location.reload(),
    lastReloadAt() {
      try {
        const v = Number(localStorage.getItem(LAST_RELOAD_KEY));
        return Number.isFinite(v) && v > 0 ? v : null;
      } catch {
        return null;
      }
    },
    markReload(ms) {
      try {
        localStorage.setItem(LAST_RELOAD_KEY, String(ms));
      } catch {
        /* a board without storage may reload twice a night, never more */
      }
    },
    setTimeout(fn, ms) {
      const id = setTimeout(fn, ms);
      return () => clearTimeout(id);
    },
  };
}
