import { paletteOf, paletteVars, type ThemeId } from '@medtablo/shared';
import type { CSSProperties } from 'react';
import { t } from '../../i18n/uk.js';
import styles from './Appearance.module.css';

/** A miniature of the board in the chosen theme. Decorative: the controls carry the meaning. */
export function Preview({
  theme,
  largeText,
  small = false,
}: {
  theme: ThemeId;
  largeText: boolean;
  small?: boolean;
}) {
  const vars = paletteVars(paletteOf(theme)) as CSSProperties;
  const rows = 3;
  return (
    <div
      className={`${styles.mini} ${largeText ? styles.miniUpper : ''} ${small ? styles.miniSmall : ''}`}
      style={vars}
      aria-hidden="true"
      data-preview={theme}
    >
      <div className={styles.miniHead}>
        <span className={styles.miniDot} />
        <span>МедТабло</span>
        <span className={styles.miniClock}>09:41</span>
      </div>
      <div className={styles.miniBody}>
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className={`${styles.miniRow} ${i % 2 ? styles.miniRowB : ''}`}>
            <span className={styles.miniSpec}>{t('appearance.previewSpec')}</span>
            <span className={styles.miniName}>{t('appearance.previewName')}</span>
            <span className={styles.miniToday}>08:00</span>
          </div>
        ))}
      </div>
    </div>
  );
}
