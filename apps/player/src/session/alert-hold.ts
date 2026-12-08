import type { PlayerAlert } from '@medtablo/shared';

/**
 * A restarted server has forgotten a running alert (ADR 0013 decision 9) and has no feed data until
 * its first successful poll. It then answers "no alert, no data, nothing ever cleared" for the same
 * region: that is "I do not know", not "all clear", and a running alert is never dropped on silence
 * (ADR 0015). Returns the warning to keep showing, or null when the answer stands.
 * Every real end carries `clearedAt` or `data`; a test is forgotten by a restart on purpose.
 */
export function heldAlert(
  shown: PlayerAlert | undefined,
  next: PlayerAlert | undefined,
): PlayerAlert | null {
  if (!shown || !next || shown.level === 'none' || shown.source !== 'api') return null;
  if (next.level !== 'none' || next.data || next.clearedAt !== null) return null;
  if (next.oblast !== shown.oblast) return null;
  // The organization's switches are current; the map is not ("no data").
  const { siren, sirenSeconds, showMap } = next;
  return { ...shown, data: false, map: null, siren, sirenSeconds, showMap };
}
