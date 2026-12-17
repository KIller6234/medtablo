import type { PlayerState } from '@medtablo/shared';

/**
 * Structural sharing for the 30 s poll: every response is a freshly parsed object, so without
 * this `state.doctors` would change identity on each poll and the board would re-render and
 * re-measure 200 rows although nothing changed. A part whose content equals the previous one keeps
 * the previous object. Comparison by stable JSON (the server and the zod parse keep key order),
 * one pass over the part: cheap next to the layout it saves. `serverTime` always comes from `next`.
 */
const PARTS = [
  'doctors',
  'languages',
  'langRotation',
  'floor',
  'organization',
  'look',
  'shelters',
] as const;

export function shareState(prev: PlayerState | null, next: PlayerState): PlayerState {
  if (!prev) return next;
  const out: PlayerState = { ...next };
  for (const key of PARTS) {
    if (prev[key] !== undefined && JSON.stringify(prev[key]) === JSON.stringify(next[key])) {
      (out as Record<string, unknown>)[key] = prev[key];
    }
  }
  return out;
}
