import { useCallback, useEffect, useRef, useState } from 'react';
import type { Screen } from '@medtablo/shared';
import { listScreens } from '../../api/screens.js';
import { ApiError } from '../../api/errors.js';
import { t } from '../../i18n/uk.js';

export const POLL_MS = 20_000;

export interface ScreenList {
  items: Screen[] | undefined;
  serverTime: string;
  /** Message of the last failed load; the previous items stay available. */
  error: string | null;
  loading: boolean;
  /** Finished loads, for "after my action" focus handling. */
  settled: number;
  reload: () => void;
}

/**
 * Loads the screens and refreshes them every 20 s while the tab is visible. A hidden tab stops
 * polling (and drops a request in flight); becoming visible again refreshes at once. The poll
 * never shows a loading state: only the first load and an explicit reload do.
 */
export function useScreenList(intervalMs = POLL_MS): ScreenList {
  const [items, setItems] = useState<Screen[] | undefined>(undefined);
  const [serverTime, setServerTime] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [settled, setSettled] = useState(0);
  const run = useRef<(visible: boolean) => void>(() => {});
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    let ctrl: AbortController | undefined;
    let alive = true;
    const schedule = () => {
      clearTimeout(timer.current);
      if (alive && !document.hidden) timer.current = setTimeout(() => load(false), intervalMs);
    };
    function load(showLoading: boolean) {
      ctrl?.abort();
      const mine = new AbortController();
      ctrl = mine;
      if (showLoading) {
        setLoading(true);
        setError(null);
      }
      listScreens(mine.signal)
        .then((res) => {
          if (mine.signal.aborted) return;
          setItems(res.items);
          setServerTime(res.serverTime);
          setError(null);
          setLoading(false);
          setSettled((n) => n + 1);
          schedule();
        })
        .catch((e: unknown) => {
          if (mine.signal.aborted) return;
          setError(e instanceof ApiError ? e.message : t('common.error'));
          setLoading(false);
          setSettled((n) => n + 1);
          schedule();
        });
    }
    const onVisibility = () => {
      if (document.hidden) {
        clearTimeout(timer.current);
        ctrl?.abort();
      } else {
        load(false);
      }
    };
    run.current = (visible) => load(visible);
    document.addEventListener('visibilitychange', onVisibility);
    load(true);
    return () => {
      alive = false;
      clearTimeout(timer.current);
      ctrl?.abort();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [intervalMs]);

  const reload = useCallback(() => run.current(true), []);
  return { items, serverTime, error, loading, settled, reload };
}
