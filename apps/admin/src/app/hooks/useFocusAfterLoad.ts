import { useCallback, useEffect, useRef, type RefObject } from 'react';

interface Pending {
  selectors: string[];
  /** `settled` when requested; focus waits for a later load (the reload after the action). */
  afterSettled: number | null;
}

/**
 * Moves focus to the first usable element among `selectors` (inside `root`) once the action has
 * been applied: right after the next commit, or after the reload it triggered (`afterReload`).
 * One-shot: the request is dropped after a single attempt, so it can never steal focus later.
 *
 * @param settled counter of finished loads (see `useAsync`)
 * @param loading a load is in flight
 */
export function useFocusAfterLoad(
  root: RefObject<HTMLElement | null>,
  settled: number,
  loading: boolean,
) {
  const pending = useRef<Pending | null>(null);
  const settledNow = useRef(settled);
  settledNow.current = settled;

  const focusAfter = useCallback((selectors: string[], afterReload = false) => {
    pending.current = { selectors, afterSettled: afterReload ? settledNow.current : null };
  }, []);

  useEffect(() => {
    const p = pending.current;
    if (!p || !root.current) return;
    if (p.afterSettled !== null && (loading || settled <= p.afterSettled)) return;
    pending.current = null;
    for (const selector of p.selectors) {
      const el = root.current.querySelector<HTMLElement>(selector);
      if (el && !(el as HTMLButtonElement).disabled) {
        el.focus();
        return;
      }
    }
  });

  return focusAfter;
}
