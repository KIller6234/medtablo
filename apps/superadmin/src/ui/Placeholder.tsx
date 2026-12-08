import { t } from '../i18n/uk.js';
import styles from './Placeholder.module.css';

/** Body of a section that has no screen yet. */
export function Placeholder() {
  return <p className={styles.box}>{t('placeholder.soon')}</p>;
}
