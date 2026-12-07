import { useEffect, useRef, useState } from 'react';
import type { PlayerState } from '@medtablo/shared';

export const callKey = (c: { ticket: string; cabinet: string }) => `${c.ticket}\u0000${c.cabinet}`;

/**
 * The calls that are NEW since the previous live snapshot (for the one calm highlight). Lives in
 * the Board, not in the strip: the strip unmounts while nobody is called, and the first call after
 * an empty queue must still count as new. The first LIVE snapshot with an answer (even an empty
 * one) only seeds the set; a language flip or a re-render with the same calls changes nothing.
 * `ok:false` / no queue keep what was seen (an outage must not turn the old calls into new ones).
 */
export function useFreshCalls(
  queue: PlayerState['queue'],
  shown: readonly string[],
): ReadonlySet<string> {
  const seen = useRef<Set<string> | null>(null);
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());
  const live = !!queue && queue.ok;
  const sig = live ? shown.join('\n') : null;
  useEffect(() => {
    if (sig === null) return;
    const now = new Set(shown);
    const prev = seen.current;
    seen.current = now;
    setFresh(prev === null ? new Set() : new Set([...now].filter((k) => !prev.has(k))));
    // `sig` stands for `shown`.
  }, [sig]);
  return fresh;
}
