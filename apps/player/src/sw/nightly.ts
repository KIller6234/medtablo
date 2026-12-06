const KYIV = 'Europe/Kyiv';
/** The quiet window of the clinic: 03:00 to 05:00 Kyiv time. */
export const WINDOW_START_SEC = 3 * 3_600;
export const WINDOW_LENGTH_SEC = 2 * 3_600;
/** Not quiet (an alert) or offline: look again after this long. */
export const RETRY_MS = 10 * 60_000;
/** One reload per night: a second one within this long is skipped (a new page draws a new random moment). */
/** Retries for a postponed reload stop at 07:00 Kyiv; after that it waits for the next night (no mid-workday reload). */
export const RETRY_UNTIL_SEC = 7 * 3_600;
export const MIN_GAP_MS = 20 * 3_600_000;
export const LAST_RELOAD_KEY = 'medtablo.lastNightlyReload';

const PARTS = new Intl.DateTimeFormat('en-GB', {
  timeZone: KYIV,
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

/** Seconds since midnight in Kyiv. */
export function kyivSeconds(ms: number): number {
  const p = Object.fromEntries(PARTS.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return Number(p.hour) * 3_600 + Number(p.minute) * 60 + Number(p.second);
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
  now(): number;
  random(): number;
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
      const last = d.lastReloadAt();
      if (last !== null && Math.abs(d.now() - last) < MIN_GAP_MS)
        arm(msUntilReload(d.now(), d.random()) + MIN_GAP_MS);
      else if (d.quiet() && d.online()) {
        d.markReload(d.now());
        d.reload();
      } else {
        // Postponed (alert, offline): look again soon, but only inside the night.
        const sec = kyivSeconds(d.now());
        if (sec >= WINDOW_START_SEC && sec < RETRY_UNTIL_SEC) arm(RETRY_MS);
        else arm(msUntilReload(d.now(), d.random()));
      }
    }, ms);
  };
  arm(msUntilReload(d.now(), d.random()));
  return () => cancel();
}

export function browserNightlyDeps(quiet: () => boolean = () => true): NightlyDeps {
  return {
    now: Date.now,
    random: Math.random,
    quiet,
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
