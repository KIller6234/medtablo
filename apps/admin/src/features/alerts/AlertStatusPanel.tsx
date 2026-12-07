import type { AlertStatusView } from '@medtablo/shared';
import { useEffect, useId, useRef, useState } from 'react';
import { getAlertStatus } from '../../api/alerts.js';
import { useAsync } from '../../app/hooks/useAsync.js';
import { t, tf } from '../../i18n/uk.js';
import schedule from '../schedule/Schedule.module.css';
import { AlertMapPreview } from './AlertMapPreview.js';
import styles from './Alerts.module.css';

/** Re-read while the page is open; the service itself polls about every 30 s. */
const REFRESH_MS = 20_000;

const when = (iso: string | null): string =>
  iso ? new Date(iso).toLocaleString('uk-UA') : t('alerts.never');

const BAD = new Set(['no_token', 'no_data', 'degraded']);

function errorText(e: NonNullable<AlertStatusView['lastError']>): string {
  const extra = e.httpStatus ? ` (HTTP ${e.httpStatus})` : '';
  return `${t(`alerts.error.${e.kind}`)}${extra}, ${t('alerts.errorAt')} ${when(e.at)}`;
}

/** Status of the connection to Ukraine Alarm and the last error (task 6.2). Read-only for all roles. */
export function AlertStatusPanel({ refreshKey = 0 }: { refreshKey?: number }) {
  const state = useAsync((signal) => getAlertStatus(signal), [refreshKey]);
  const [spin, setSpin] = useState(false);
  const [live, setLive] = useState('');
  const id = useId();
  const reload = state.reload;

  useEffect(() => {
    // A hidden tab does not poll; it refreshes when shown again.
    const timer = setInterval(() => {
      if (!document.hidden) void reload();
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [reload]);

  const s = state.data;
  // Announce a CHANGE of the state (not every poll) to screen readers.
  const summary = s ? `${t(`alerts.status.${s.status}`)}. ${t(`alerts.level.${s.level}`)}` : '';
  const lastSummary = useRef('');
  useEffect(() => {
    if (summary && lastSummary.current && summary !== lastSummary.current) setLive(summary);
    lastSummary.current = summary;
  }, [summary]);
  return (
    <section className={`${schedule.panel} ${styles.statusBox}`} aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`}>{t('alerts.statusTitle')}</h2>
      {state.error && !s ? (
        <div role="alert" className={schedule.alert}>
          <p>
            {t('alerts.statusError')}: {state.error}
          </p>
        </div>
      ) : !s ? (
        <p role="status" className={schedule.muted}>
          {t('alerts.statusLoading')}
        </p>
      ) : (
        <dl className={styles.statusList} data-alert-status={s.status}>
          <dt>{t('alerts.statusLabel')}</dt>
          <dd className={BAD.has(s.status) ? styles.stateBad : styles.stateOk}>
            {t(`alerts.status.${s.status}`)}
          </dd>
          <dt>{t('alerts.levelLabel')}</dt>
          <dd>
            {t(`alerts.level.${s.level}`)}
            {s.source === 'test' && s.level !== 'none' ? ` (${t('alerts.testMark')})` : ''}
          </dd>
          <dt>{t('alerts.lastSuccess')}</dt>
          <dd>{when(s.lastSuccessAt)}</dd>
          <dt>{t('alerts.nextAttempt')}</dt>
          <dd>{s.nextAttemptAt ? when(s.nextAttemptAt) : t('common.dash')}</dd>
          {s.effectiveIntervalSec ? (
            <>
              <dt>{t('alerts.intervalLabel')}</dt>
              <dd>{tf('alerts.intervalValue', { n: s.effectiveIntervalSec })}</dd>
            </>
          ) : null}
          {s.snapshotAgeSec !== null && s.snapshotAgeSec !== undefined ? (
            <>
              <dt>{t('alerts.dataAgeLabel')}</dt>
              <dd>{tf('alerts.dataAgeValue', { n: s.snapshotAgeSec })}</dd>
            </>
          ) : null}
          {s.unknownRegions > 0 ? (
            <>
              <dt>{t('alerts.unknownRegionsLabel')}</dt>
              <dd className={styles.stateBad}>
                {tf('alerts.unknownRegionsHint', { n: s.unknownRegions })}
              </dd>
            </>
          ) : null}
          {Object.keys(s.ignoredTypes).length > 0 ? (
            <>
              <dt>{t('alerts.ignoredLabel')}</dt>
              <dd>
                {Object.entries(s.ignoredTypes)
                  .map(([type, n]) => `${type}: ${n}`)
                  .join(', ')}
              </dd>
            </>
          ) : null}
          <dt>{t('alerts.lastErrorLabel')}</dt>
          <dd>{s.lastError ? errorText(s.lastError) : t('common.dash')}</dd>
        </dl>
      )}
      {s ? <AlertMapPreview status={s} /> : null}
      {state.error && s ? (
        <p role="alert" className={schedule.error}>
          {t('alerts.statusError')}: {state.error}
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
              setLive(ok ? t('alerts.refreshed') : t('alerts.statusError'));
            });
          }}
        >
          {spin ? t('alerts.refreshing') : t('alerts.refresh')}
        </button>
      </div>
    </section>
  );
}
