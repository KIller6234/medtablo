import type { AuditPage } from '@medtablo/shared';
import { useRef, useState } from 'react';
import { getAudit } from '../../api/audit.js';
import { ApiError } from '../../api/errors.js';
import { useAsync } from '../../app/hooks/useAsync.js';
import { t, tf } from '../../i18n/uk.js';
import schedule from '../schedule/Schedule.module.css';
import users from '../users/Users.module.css';
import { actionLabel, actorLabel, detailsText, kyivTime } from './labels.js';

/** Read-only journal, newest first (admin only; the server enforces it). */
export default function AuditTab() {
  const state = useAsync((signal) => getAudit(undefined, signal), []);
  const [more, setMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const countRef = useRef<HTMLParagraphElement>(null);
  const page: AuditPage | undefined = state.data;

  async function loadMore(cursor: string) {
    if (more) return;
    setMore(true);
    setMoreError(null);
    try {
      const next = await getAudit(cursor);
      state.setData((old) => ({
        items: [...(old?.items ?? []), ...next.items],
        nextCursor: next.nextCursor,
      }));
      // The last page removes the button: the focus moves to the count line.
      if (!next.nextCursor) countRef.current?.focus();
    } catch (err) {
      setMoreError(err instanceof ApiError ? err.message : t('common.error'));
    } finally {
      setMore(false);
    }
  }

  return (
    <div className={schedule.panel}>
      <p className={schedule.muted}>{t('audit.intro')}</p>
      <div className={schedule.toolbar}>
        <button
          type="button"
          className={schedule.btn}
          aria-disabled={state.loading}
          onClick={() => {
            if (!state.loading) void state.reload();
          }}
        >
          {t('audit.refresh')}
        </button>
      </div>
      {state.error ? (
        <div role="alert" className={schedule.alert}>
          <p>
            {t('audit.loadError')}: {state.error}
          </p>
          <button type="button" className={schedule.btn} onClick={() => void state.reload()}>
            {t('audit.retry')}
          </button>
        </div>
      ) : null}
      {!page && !state.error ? (
        <p role="status" className={schedule.muted}>
          {t('audit.loading')}
        </p>
      ) : null}
      {page && page.items.length === 0 ? <p>{t('audit.empty')}</p> : null}
      {page && page.items.length > 0 ? (
        <>
          <table className={users.table}>
            <caption className="sr-only">{t('audit.caption')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('audit.when')}</th>
                <th scope="col">{t('audit.who')}</th>
                <th scope="col">{t('audit.what')}</th>
                <th scope="col">{t('audit.details')}</th>
              </tr>
            </thead>
            <tbody>
              {page.items.map((item) => (
                <tr key={item.id}>
                  <td data-label={t('audit.when')}>
                    <time dateTime={item.createdAt}>{kyivTime(item.createdAt)}</time>
                  </td>
                  <td data-label={t('audit.who')}>{actorLabel(item.actor)}</td>
                  <td data-label={t('audit.what')}>{actionLabel(item)}</td>
                  <td data-label={t('audit.details')}>{detailsText(item) || t('common.dash')}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p ref={countRef} tabIndex={-1} role="status" className={schedule.muted}>
            {tf('audit.shown', { n: page.items.length })}
          </p>
        </>
      ) : null}
      {moreError ? (
        <p role="alert" className={schedule.error}>
          {t('audit.loadError')}: {moreError}
        </p>
      ) : null}
      {page?.nextCursor ? (
        <div>
          <button
            type="button"
            className={schedule.btn}
            aria-disabled={more}
            onClick={() => void loadMore(page.nextCursor!)}
          >
            {t('audit.more')}
          </button>
        </div>
      ) : null}
    </div>
  );
}
