import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../../api/errors.js';
import { t } from '../../i18n/uk.js';

export const errorText = (e: unknown): string =>
  e instanceof ApiError
    ? e.code === 'validation_error'
      ? t('clients.error.server')
      : e.message
    : t('common.error');

/** Loads on mount and when `key` changes; the old data stays while the same key reloads. */
export function useLoad<T>(key: string, load: (signal: AbortSignal) => Promise<T>) {
  const [state, setState] = useState<{ key: string; data?: T; error?: string }>({ key });
  const [attempt, setAttempt] = useState(0);
  const loader = useRef(load);
  loader.current = load;

  useEffect(() => {
    const ctrl = new AbortController();
    loader
      .current(ctrl.signal)
      .then((data) => {
        if (!ctrl.signal.aborted) setState({ key, data });
      })
      .catch((e: unknown) => {
        if (ctrl.signal.aborted) return;
        setState((s) => ({ ...(s.key === key ? s : { key }), error: errorText(e) }));
      });
    return () => ctrl.abort();
  }, [key, attempt]);

  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  const current = state.key === key ? state : { key };
  return { data: current.data, error: current.error, reload };
}

/**
 * The title of a page of this section. In a microtask: the shell sets the section title in an
 * effect that runs after this one when both mount together.
 */
export function usePageTitle(title: string): void {
  useEffect(() => {
    let current = true;
    queueMicrotask(() => {
      if (current) document.title = `${title} — ${t('app.documentTitle')}`;
    });
    return () => {
      current = false;
    };
  }, [title]);
}

/** After a navigation inside the section the focused link is gone: focus the heading. */
export function useHeadingFocus(active: boolean) {
  const ref = useRef<HTMLHeadingElement>(null);
  const wanted = useRef(active);
  useEffect(() => {
    if (wanted.current) ref.current?.focus();
  }, []);
  return ref;
}
