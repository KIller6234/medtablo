import styles from '../features/clients/clients.module.css';
import { t } from '../i18n/uk.js';
import { goTo } from './filters.js';

/**
 * Previous / next and the page number. The buttons stay focusable at the ends (`aria-disabled`, not
 * `disabled`), so the focus is not lost when the last page is reached; a click there does nothing.
 */
export function PageButtons({
  page,
  pages,
  onGo,
}: {
  page: number;
  pages: number;
  onGo: (page: number) => void;
}) {
  const first = page <= 1;
  const last = page >= pages;
  return (
    <>
      <button
        type="button"
        className={styles.button}
        aria-disabled={first}
        onClick={() => {
          if (!first) onGo(page - 1);
        }}
      >
        {t('clients.list.prev')}
      </button>
      <span role="status">
        {t('clients.list.page')} {page} / {pages}
      </span>
      <button
        type="button"
        className={styles.button}
        aria-disabled={last}
        onClick={() => {
          if (!last) onGo(page + 1);
        }}
      >
        {t('clients.list.next')}
      </button>
    </>
  );
}

/** Total and the buttons of a paginated list. */
export function Pager({
  section,
  params,
  list,
}: {
  section: string;
  params: URLSearchParams;
  list: { total: number; page: number; pageSize: number };
}) {
  const pages = Math.max(1, Math.ceil(list.total / list.pageSize));
  const go = (page: number) => {
    const next = new URLSearchParams(params);
    next.set('page', String(page));
    goTo(section, next);
  };
  return (
    <div className={styles.row}>
      <p role="status">
        {t('clients.list.shown')}: {list.total}
      </p>
      {pages > 1 || list.page > 1 ? <PageButtons page={list.page} pages={pages} onGo={go} /> : null}
    </div>
  );
}
