import { SIREN_SECONDS } from '@medtablo/shared';
import type { AlertTransition } from '../alert/transition.js';
import { alertView } from '../alert/view.js';
import { serverNow } from '../serverClock.js';

/** What the controller needs from the sound card (the WebAudio wrapper, or a fake in tests). */
export interface SirenAudio {
  /** Rising two-tone siren for `ms`; replaces one that is still sounding. Silent if audio is locked. */
  play(ms: number): void;
  stop(): void;
  /** The short "all clear" signal; `stop()` (which silences the siren) does not cut it. */
  chime(): void;
}

export interface SirenDeps {
  audio: SirenAudio;
  now?: () => number;
  /** Server time: decides whether the "all clear" screen is still the news of the moment. */
  serverTime?: () => number;
  setTimer?: (fn: () => void, ms: number) => () => void;
}

/**
 * One siren sound lasts `sirenSeconds` of the alert settings (10-60 s, default 30: customer
 * decision, task A.3) and repeats every 60 s while the alert lasts (CLAUDE.md).
 */
export const SIREN_MS = SIREN_SECONDS.default * 1000;
export const SIREN_REPEAT_MS = 60_000;

/** Milliseconds of one sound for a settings value; anything out of range falls back to the default. */
export function sirenMs(seconds: number | undefined): number {
  const { min, max } = SIREN_SECONDS;
  return Number.isInteger(seconds) && seconds! >= min && seconds! <= max
    ? seconds! * 1000
    : SIREN_MS;
}
/**
 * A `start` this soon after an ABRUPT end (the alert vanished without a `clearedAt`: the server
 * restarted and forgot it, ADR 0013 decisions 8-9) is the same alert seen again, not a new one.
 */
export const REPLAY_WINDOW_MS = 180_000;

export interface Siren {
  /** A live transition of the alert block (never a cached one: `useAlertTransition` guarantees it). */
  handle(t: AlertTransition): void;
  /**
   * The alert block of the latest live state: the organization turned the siren off, or the alert
   * is gone. `seconds` (the length setting) is used by the next repeat, never cuts a running sound.
   */
  sync(running: boolean, siren: boolean, seconds?: number): void;
  stop(): void;
}

/**
 * When the siren sounds (ADR 0013 decisions 8-9, CLAUDE.md): at a live start and a live escalation
 * yellow -> red (once each), then every 60 s while the alert lasts; never when the organization's
 * `siren` flag is off, never for a start that is a replay after a server restart (it only re-arms the 60 s repeat), never from a cache
 * or from a page loaded in the middle of an alert (those make no transition). Pure scheduling:
 * the clock and the timers are injected.
 */
export function createSiren({
  audio,
  now = Date.now,
  serverTime = serverNow,
  setTimer = (fn, ms) => {
    const id = setTimeout(fn, ms);
    return () => clearTimeout(id);
  },
}: SirenDeps): Siren {
  let cancel: (() => void) | null = null;
  let abruptAt: number | null = null;
  let ms = SIREN_MS;

  const halt = () => {
    cancel?.();
    cancel = null;
    audio.stop();
  };
  /** `immediate` false = a silent replay: only the 60 s repeat is (re)armed. */
  const sound = (immediate = true) => {
    cancel?.();
    if (immediate) audio.play(ms);
    const again = () => {
      audio.play(ms);
      cancel = setTimer(again, SIREN_REPEAT_MS);
    };
    cancel = setTimer(again, SIREN_REPEAT_MS);
  };

  return {
    handle(t) {
      if (t.kind === 'end') {
        halt();
        abruptAt = t.abrupt ? now() : null;
        // The signal belongs to «ВІДБІЙ» (SPEC 6.4.5): same switch as the siren, only while that
        // screen shows, never for an alert that just vanished.
        if (!t.abrupt && t.to.siren && alertView(t.to, serverTime()) === 'clear') audio.chime();
        return;
      }
      ms = sirenMs(t.to.sirenSeconds);
      if (!t.to.siren) return;
      if (t.kind === 'start') {
        const replay = abruptAt !== null && now() - abruptAt <= REPLAY_WINDOW_MS;
        abruptAt = null;
        if (replay) return sound(false);
      }
      sound();
    },
    sync(running, siren, seconds) {
      if (seconds !== undefined) ms = sirenMs(seconds);
      if (!running || !siren) halt();
    },
    stop: halt,
  };
}
