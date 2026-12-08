import styles from '../features/clients/clients.module.css';
import { t } from '../i18n/uk.js';
import { goTo } from './filters.js';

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
      {pages > 1 || list.page > 1 ? (
        <>
          <button
            type="button"
            className={styles.button}
            disabled={list.page <= 1}
            onClick={() => go(list.page - 1)}
          >
            {t('clients.list.prev')}
          </button>
          <span>
            {t('clients.list.page')} {list.page} / {pages}
          </span>
          <button
            type="button"
            className={styles.button}
            disabled={list.page >= pages}
            onClick={() => go(list.page + 1)}
          >
            {t('clients.list.next')}
          </button>
        </>
      ) : null}
    </div>
  );
}
