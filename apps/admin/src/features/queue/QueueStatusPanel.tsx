import type { QueueStatusView } from '@medtablo/shared';
import { useEffect, useId, useState } from 'react';
import { getQueueStatus } from '../../api/queue.js';
import { useAsync } from '../../app/hooks/useAsync.js';
import { t } from '../../i18n/uk.js';
import alerts from '../alerts/Alerts.module.css';
import schedule from '../schedule/Schedule.module.css';

const REFRESH_MS = 10_000;
const BAD = new Set(['down', 'degraded']);

const when = (iso: string | null): string =>
  iso ? new Date(iso).toLocaleString('uk-UA') : t('queue.never');

function errorText(e: NonNullable<QueueStatusView['lastError']>): string {
  const extra = e.httpStatus ? ` (HTTP ${e.httpStatus})` : '';
  return `${t(`queue.error.${e.kind}`)}${extra}, ${t('queue.errorAt')} ${when(e.at)}`;
}

/** Connection status of the queue poller and its last error (task 7.1). Read-only for all roles. */
export function QueueStatusPanel({ refreshKey = 0 }: { refreshKey?: number }) {
  const state = useAsync((signal) => getQueueStatus(signal), [refreshKey]);
  const [spin, setSpin] = useState(false);
  const [live, setLive] = useState('');
  const id = useId();
  const reload = state.reload;

  useEffect(() => {
    const timer = setInterval(() => {
      if (!document.hidden) void reload();
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [reload]);

  const s = state.data;
  return (
    <section className={`${schedule.panel} ${alerts.statusBox}`} aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`}>{t('queue.statusTitle')}</h2>
      {state.error && !s ? (
        <div role="alert" className={schedule.alert}>
          <p>
            {t('queue.statusError')}: {state.error}
          </p>
        </div>
      ) : !s ? (
        <p role="status" className={schedule.muted}>
          {t('queue.statusLoading')}
        </p>
      ) : (
        <dl className={alerts.statusList} data-queue-status={s.status}>
          <dt>{t('queue.statusLabel')}</dt>
          <dd className={BAD.has(s.status) ? alerts.stateBad : alerts.stateOk}>
            {t(`queue.status.${s.status}`)}
          </dd>
          <dt>{t('queue.callsLabel')}</dt>
          <dd>{s.callsCount}</dd>
          {s.skipped > 0 ? (
            <>
              <dt>{t('queue.skippedLabel')}</dt>
              <dd>{s.skipped}</dd>
            </>
          ) : null}
          <dt>{t('queue.lastSuccess')}</dt>
          <dd>{when(s.lastSuccessAt)}</dd>
          <dt>{t('queue.nextAttempt')}</dt>
          <dd>{s.nextAttemptAt ? when(s.nextAttemptAt) : t('common.dash')}</dd>
          <dt>{t('queue.lastErrorLabel')}</dt>
          <dd>{s.lastError ? errorText(s.lastError) : t('common.dash')}</dd>
        </dl>
      )}
      {state.error && s ? (
        <p role="alert" className={schedule.error}>
          {t('queue.statusError')}: {state.error}
        </p>
      ) : null}
      <p role="status" className="sr-only">
        {live}
      </p>
      <div>
        <button
          type="button"
          className={schedule.btn}
          aria-disabled={spin}
          onClick={() => {
            if (spin) return;
            setSpin(true);
            void reload().then((ok) => {
              setSpin(false);
              setLive(ok ? t('queue.refreshed') : t('queue.statusError'));
            });
          }}
        >
          {spin ? t('queue.refreshing') : t('queue.refresh')}
        </button>
      </div>
    </section>
  );
}
