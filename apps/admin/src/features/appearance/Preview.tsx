import { paletteOf, paletteVars, textOn, type ThemeId } from '@medtablo/shared';
import type { CSSProperties } from 'react';
import { t } from '../../i18n/uk.js';
import styles from './Appearance.module.css';

/** A miniature of the board in the chosen theme. Decorative: the controls carry the meaning. */
export interface PreviewBrand {
  bgColor: string | null;
  /** An address or a `data:` URL of the picture. */
  imageUrl: string | null;
  dim: number;
  footer: string;
}

export function Preview({
  theme,
  largeText,
  small = false,
  brand,
}: {
  theme: ThemeId;
  largeText: boolean;
  small?: boolean;
  brand?: PreviewBrand;
}) {
  const vars = {
    ...paletteVars(paletteOf(theme)),
    ...(brand?.bgColor && !brand.imageUrl
      ? { '--bg': brand.bgColor, '--bg-text': textOn(brand.bgColor) }
      : {}),
  } as CSSProperties;
  const rows = 3;
  return (
    <div
      className={`${styles.mini} ${largeText ? styles.miniUpper : ''} ${small ? styles.miniSmall : ''}`}
      style={vars}
      aria-hidden="true"
      data-preview={theme}
    >
      {brand?.imageUrl ? (
        <>
          <div
            className={styles.miniBgImg}
            style={{ backgroundImage: `url("${brand.imageUrl}")` }}
          />
          <div className={styles.miniVeil} style={{ opacity: brand.dim / 100 }} />
        </>
      ) : null}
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
        {brand ? <div className={styles.miniGap}>{t('appearance.previewPager')}</div> : null}
      </div>
      {brand?.footer ? <div className={styles.miniFoot}>{brand.footer}</div> : null}
    </div>
  );
}
