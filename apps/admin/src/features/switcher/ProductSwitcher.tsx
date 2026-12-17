import { useEffect, useId, useRef, useState } from 'react';
import { t, tf } from '../../i18n/uk.js';
import { CABINET_PRODUCTS } from './flag.js';
import { useSwitcher } from './SwitcherProvider.js';
import styles from './Switcher.module.css';

/**
 * Compact product and branch pickers for the header (КК-3). Native selects: keyboard, screen
 * readers and touch work for free. Hidden while there is nothing to choose between.
 */
export function ProductSwitcher() {
  const state = useSwitcher();
  const productId = useId();
  const branchId = useId();
  // The live region exists from the first render; it only gets text after the choice has changed
  // (the answer of the server, not the click), so nothing is read out on load.
  const [said, setSaid] = useState('');
  const shown = useRef<string | null>(null);
  const nowId = state?.info.selected.branchId ?? null;
  const nowName = state?.info.branches.find((b) => b.id === nowId)?.name;
  useEffect(() => {
    if (shown.current !== null && nowId !== null && shown.current !== nowId && nowName) {
      setSaid(tf('switcher.branchChanged', { name: nowName }));
    }
    if (nowId !== null) shown.current = nowId;
  }, [nowId, nowName]);
  if (!state) return null;
  const { info, select } = state;
  const products = info.products.filter((p) => CABINET_PRODUCTS.includes(p.code));
  const manyProducts = products.length > 1;
  const manyBranches = info.branches.length > 1;
  if (!manyProducts && !manyBranches) return null;

  return (
    <div role="group" aria-label={t('switcher.regionLabel')} className={styles.root}>
      {manyProducts ? (
        <div className={styles.field}>
          <label htmlFor={productId}>{t('switcher.product')}</label>
          <select
            id={productId}
            value={info.selected.productCode ?? ''}
            title={products.find((p) => p.code === info.selected.productCode)?.name}
            onChange={(e) => select({ productCode: e.target.value })}
          >
            {products.map((p) => (
              <option key={p.code} value={p.code}>
                {p.name}
              </option>
            ))}
          </select>
        </div>
      ) : null}
      {manyBranches ? (
        <div className={styles.field}>
          <label htmlFor={branchId}>{t('switcher.branch')}</label>
          <select
            id={branchId}
            value={info.selected.branchId ?? ''}
            title={info.branches.find((b) => b.id === info.selected.branchId)?.name}
            onChange={(e) => select({ branchId: e.target.value })}
          >
            {info.branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </div>
      ) : null}
      <p role="status" className="sr-only">
        {said}
      </p>
    </div>
  );
}
