import type { PlayerAlert } from '@medtablo/shared';
import { useEffect, useRef } from 'react';

/**
 * What changed between two alert blocks the player has SEEN from the server.
 *  - `start`: none -> yellow/red. This is the only moment the siren (6.5) may start.
 *  - `escalate`: yellow -> red.
 *  - `end`: yellow/red -> none. `abrupt` = the server sent no `clearedAt` change (a restart
 *    forgets the running alert, ADR 0013 decision 9): a following `start` may be the same alert
 *    seen again, so 6.5 must not sound the siren for it from `since` alone.
 */
export interface AlertTransition {
  kind: 'start' | 'escalate' | 'end';
  from: PlayerAlert;
  to: PlayerAlert;
  abrupt: boolean;
}

const running = (a: PlayerAlert | undefined): boolean => a !== undefined && a.level !== 'none';

/**
 * Pure. `prev` = the last LIVE block seen by this page (undefined before the first live state,
 * so loading a page in the middle of an alert is NOT a start). Returns null when nothing happened.
 */
export function alertTransition(
  prev: PlayerAlert | undefined,
  next: PlayerAlert | undefined,
): AlertTransition | null {
  if (!prev || !next) return null;
  if (!running(prev) && running(next))
    return { kind: 'start', from: prev, to: next, abrupt: false };
  if (prev.level === 'yellow' && next.level === 'red')
    return { kind: 'escalate', from: prev, to: next, abrupt: false };
  if (running(prev) && !running(next))
    return { kind: 'end', from: prev, to: next, abrupt: next.clearedAt === prev.clearedAt };
  return null;
}

/**
 * Hook for the siren (6.5): calls `onTransition` for live changes only. `live` must be true only
 * for a state that came from the network (`snapshot.source === 'network'`); a cached state
 * neither fires nor becomes the baseline, so a page started from the cache has to see one live
 * state first, and the siren never starts from the cache.
 */
export function useAlertTransition(
  alert: PlayerAlert | undefined,
  live: boolean,
  onTransition: (t: AlertTransition) => void,
): void {
  const last = useRef<PlayerAlert | undefined>(undefined);
  const cb = useRef(onTransition);
  cb.current = onTransition;
  useEffect(() => {
    if (!live) return;
    // A running alert whose block is gone expired on this board (30 min without a confirmation):
    // an abrupt end, so a later read that brings it back is a start again.
    const next =
      alert ?? (running(last.current) ? { ...last.current!, level: 'none' as const } : undefined);
    const t = alertTransition(last.current, next);
    last.current = next ?? last.current;
    if (t) cb.current(t);
  }, [alert, live]);
}
