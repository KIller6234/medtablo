import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../../api/errors.js';
import { t } from '../../i18n/uk.js';

export interface AsyncState<T> {
  data: T | undefined;
  /** User-facing message of the last failed load; cleared when a new load starts. */
  error: string | null;
  /** True while a load is in flight (data of the previous load stays available). */
  loading: boolean;
  /** Counts finished (not aborted) loads: lets callers wait for "the data after my action". */
  settled: number;
  reload: () => void;
}

/** Loads on mount and whenever `deps` change; aborts the previous request and on unmount. */
export function useAsync<T>(
  load: (signal: AbortSignal) => Promise<T>,
  deps: readonly unknown[],
): AsyncState<T> {
  const [data, setData] = useState<T | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [settled, setSettled] = useState(0);
  const [tick, setTick] = useState(0);
  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    const ctrl = new AbortController();
    setLoading(true);
    setError(null);
    loadRef
      .current(ctrl.signal)
      .then((value) => {
        if (ctrl.signal.aborted) return;
        setData(value);
        setLoading(false);
        setSettled((n) => n + 1);
      })
      .catch((e: unknown) => {
        if (ctrl.signal.aborted) return;
        setError(e instanceof ApiError ? e.message : t('common.error'));
        setLoading(false);
        setSettled((n) => n + 1);
      });
    return () => ctrl.abort();
  }, [...deps, tick]);

  const reload = useCallback(() => setTick((n) => n + 1), []);
  return { data, error, loading, settled, reload };
}
