import { FALLBACK_LANG, LANG_ROTATION_SECONDS, type PlayerState } from '@medtablo/shared';
import { useEffect, useReducer } from 'react';

export interface Rotation {
  langs: readonly string[];
  seconds: number;
}

const DEFAULT_SECONDS = 15;

/** The interval as the board uses it: a whole number of seconds inside the 10..60 contract. */
function intervalMs(seconds: number): number {
  const s = Number.isFinite(seconds) ? Math.round(seconds) : DEFAULT_SECONDS;
  return Math.min(LANG_ROTATION_SECONDS.max, Math.max(LANG_ROTATION_SECONDS.min, s)) * 1000;
}

/**
 * Which slot of the rotation `nowMs` falls into. It comes from the wall clock, not from a counter
 * started at mount: screens with the same settings switch at the same moment, a restart does not
 * reset the cycle, and a throttled hidden tab catches up by itself.
 */
export function rotationStep(rotation: Rotation, nowMs: number): number {
  return Math.floor(nowMs / intervalMs(rotation.seconds));
}

/** The language shown at `nowMs`: a pure function of the time and the settings (no timers). */
export function currentLang(rotation: Rotation, nowMs: number): string {
  return langAtStep(rotation, rotationStep(rotation, nowMs));
}

function langAtStep(rotation: Rotation, step: number): string {
  const n = rotation.langs.length;
  if (n === 0) return FALLBACK_LANG;
  if (n === 1) return rotation.langs[0]!;
  return rotation.langs[((step % n) + n) % n]!;
}

/** A device clock further off than this from the server is not trusted as a skew (0 is used). */
export const MAX_CLOCK_SKEW_MS = 3_600_000;

/**
 * `serverTime - deviceNow`: added to the device clock it gives server time, so TVs with a wrong
 * clock still switch language in the same slot as the others. Call it when a FRESH state
 * arrives (a replayed cached state would carry an old serverTime). Missing, unparsable or
 * absurd (> 1 h) values give 0: the device clock is used as it is.
 */
export function serverOffset(serverTime: string | undefined, deviceNow: number): number {
  const server = serverTime ? Date.parse(serverTime) : Number.NaN;
  const offset = server - deviceNow;
  return Number.isFinite(offset) && Math.abs(offset) <= MAX_CLOCK_SKEW_MS ? offset : 0;
}

/** Milliseconds until the next switch (always > 0). */
export function msToNextSwitch(seconds: number, nowMs: number): number {
  const len = intervalMs(seconds);
  return len - (((nowMs % len) + len) % len);
}

/**
 * The rotation of a state. Only languages the state carries data for can be shown. A state that
 * went through `playerStateSchema` always has `langRotation` (the schema default is uk + en);
 * the branch without it is for a state object that did not (a copy stored before 4.2, a test
 * fixture): it shows its first language and never rotates.
 */
export function rotationOf(
  state: (Pick<PlayerState, 'languages'> & Partial<Pick<PlayerState, 'langRotation'>>) | null,
): Rotation {
  const known = new Set((state?.languages ?? []).map((l) => l.code));
  const first = state?.languages?.[0]?.code ?? FALLBACK_LANG;
  const sent = state?.langRotation;
  if (!sent) return { langs: [first], seconds: DEFAULT_SECONDS };
  const langs = sent.langs.filter((c) => known.has(c) || c === FALLBACK_LANG);
  return { langs: langs.length > 0 ? langs : [first], seconds: sent.seconds };
}

const wallClock = () => Date.now();

/**
 * The language to draw now and the slot number (the board alternates a CSS animation on it).
 * `clock` is the device clock corrected by `serverOffset`; it must be a stable function.
 * One timer, armed for the next boundary only (none for a single language); the component
 * re-renders only when the slot really changes.
 */
export function useRotation(
  rotation: Rotation,
  clock: () => number = wallClock,
): { code: string; step: number } {
  const [, bump] = useReducer((n: number) => n + 1, 0);
  const { seconds } = rotation;
  const many = rotation.langs.length > 1;
  useEffect(() => {
    if (!many) return;
    let last = rotationStep({ langs: [], seconds }, clock());
    let id: ReturnType<typeof setTimeout>;
    const arm = () => {
      const t = clock();
      const step = rotationStep({ langs: [], seconds }, t);
      if (step !== last) {
        last = step;
        bump();
      }
      // A timer that fires a hair early finds the old slot and simply re-arms for the rest.
      id = setTimeout(arm, msToNextSwitch(seconds, t));
    };
    id = setTimeout(arm, msToNextSwitch(seconds, clock()));
    return () => clearTimeout(id);
  }, [many, seconds, clock]);
  const step = rotationStep(rotation, clock());
  return { code: langAtStep(rotation, step), step };
}
