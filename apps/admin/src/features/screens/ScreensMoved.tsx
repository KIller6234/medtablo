import { t } from '../../i18n/uk.js';
import styles from './Screens.module.css';

/**
 * The tab of a sector product keeps its section "Екрани" as one line with a link: the board template of a screen is
 * chosen in the common tab "Екрани" (ADR 0055), where an operator who knows the old place finds the new one.
 * Its own small card: the screens feature does not depend on the parts of the education tab.
 */
export function ScreensMoved() {
  return (
    <section className={styles.moved} aria-label={t('tabs.screens')}>
      <h2 tabIndex={-1} data-edu-heading="">
        {t('tabs.screens')}
      </h2>
      <p>{t('screens.tpl.movedText')}</p>
      <p>
        <a href="#/screens">{t('screens.tpl.movedLink')}</a>
      </p>
    </section>
  );
}
