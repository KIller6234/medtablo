import { useCallback, useEffect, useState } from 'react';
import { ApiError } from '../../api/errors.js';
import { t } from '../../i18n/uk.js';
import { isSector, SECTORS, type ScreenTemplate, type TargetOption } from './templates.js';

export type Targets =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; items: TargetOption[] }
  | { status: 'error'; message: string };

/**
 * The list a template's target is chosen from (groups, halls or stops), loaded from the product's own list route
 * only when a sector template that can be saved is chosen; the medical template has no target list and asks nothing.
 */
export function useTemplateTargets(
  template: ScreenTemplate,
  enabled = true,
): {
  targets: Targets;
  retry: () => void;
} {
  const [targets, setTargets] = useState<Targets>({ status: 'idle' });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    // No list for the base template, nor for a template that cannot be saved (no access, a closed product).
    if (!isSector(template) || !enabled) {
      setTargets({ status: 'idle' });
      return;
    }
    const ctl = new AbortController();
    setTargets({ status: 'loading' });
    SECTORS[template].load(ctl.signal).then(
      (items) => setTargets({ status: 'ready', items }),
      (e: unknown) => {
        if (ctl.signal.aborted) return;
        setTargets({
          status: 'error',
          message: e instanceof ApiError ? e.message : t('screens.tpl.loadError'),
        });
      },
    );
    return () => ctl.abort();
  }, [template, enabled, tick]);
  const retry = useCallback(() => setTick((n) => n + 1), []);
  return { targets, retry };
}
