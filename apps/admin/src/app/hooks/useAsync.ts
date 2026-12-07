import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';
import { ApiError } from '../../api/errors.js';
import { t } from '../../i18n/uk.js';

export interface AsyncState<T> {
  data: T | undefined;
  /** Replace the loaded value after a save (no request); an updater gets the latest value. */
  setData: Dispatch<SetStateAction<T | undefined>>;
  /** User-facing message of the last failed load; cleared when a new load starts. */
  error: string | null;
  /** True while a load is in flight (data of the previous load stays available). */
  loading: boolean;
  /** Counts finished (not aborted) loads: lets callers wait for "the data after my action". */
  settled: number;
  /** Loads again keeping `data`; resolves true when that load succeeded (409: "refresh, repeat"). */
  reload: () => Promise<boolean>;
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
  const waiters = useRef<((ok: boolean) => void)[]>([]);

  useEffect(() => {
    const ctrl = new AbortController();
    setLoading(true);
    setError(null);
    const done = (ok: boolean) => {
      const list = waiters.current;
      waiters.current = [];
      list.forEach((w) => w(ok));
    };
    loadRef
      .current(ctrl.signal)
      .then((value) => {
        if (ctrl.signal.aborted) return;
        setData(value);
        setLoading(false);
        setSettled((n) => n + 1);
        done(true);
      })
      .catch((e: unknown) => {
        if (ctrl.signal.aborted) return;
        setError(e instanceof ApiError ? e.message : t('common.error'));
        setLoading(false);
        setSettled((n) => n + 1);
        done(false);
      });
    return () => ctrl.abort();
  }, [...deps, tick]);

  const reload = useCallback(
    () =>
      new Promise<boolean>((resolve) => {
        waiters.current.push(resolve);
        setTick((n) => n + 1);
      }),
    [],
  );
  return { data, setData, error, loading, settled, reload };
}
