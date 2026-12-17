// СА-7: the state of the platform for the operator. One read of `GET /api/platform/monitoring` every
// 30 seconds (and on the button), the old figures stay on the page while it loads or fails, so the
// page does not blink. Only counts, states and times are shown: no path, no error text, no token.
import { useEffect, useId, useState, type ReactNode } from 'react';
import { loadMonitoring, type Monitoring } from '../../api/monitoring.js';
import { t, type MessageKey } from '../../i18n/uk.js';
import styles from '../clients/clients.module.css';
import { formatInstant } from '../clients/format.js';
import { useLoad, useRefreshNotice } from '../clients/hooks.js';
import { LoadState } from '../clients/parts.js';
import own from '../dashboard/dashboard.module.css';

export const REFRESH_MS = 30_000;
const AUTO_KEY = 'monitoring.autoRefresh';

const fill = (text: string, values: Record<string, string | number>): string =>
  Object.entries(values).reduce((s, [k, v]) => s.replaceAll(`{${k}}`, String(v)), text);

export function MonitoringPage() {
  const { data, error, reload } = useLoad('monitoring', loadMonitoring);
  // Only the button announces itself: the 30 second refresh must not talk to a screen reader.
  const notice = useRefreshNotice(data, data?.time, error, t('monitoring.updatedAt'));
  // WCAG 2.2.2: the operator can stop the moving content; the choice lives for the session.
  const [auto, setAuto] = useState(() => sessionStorage.getItem(AUTO_KEY) !== 'off');
  const toggleAuto = (on: boolean) => {
    setAuto(on);
    sessionStorage.setItem(AUTO_KEY, on ? 'on' : 'off');
  };

  useEffect(() => {
    if (!auto) return;
    const timer = setInterval(() => {
      if (!document.hidden) reload();
    }, REFRESH_MS);
    // Coming back to the tab: the numbers may be minutes old, read at once.
    const onVisible = () => {
      if (!document.hidden) reload();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [reload, auto]);

  if (!data) return <LoadState error={error} retry={reload} />;
  return (
    <div className={`${styles.stack} ${own.page}`}>
      <div className={`${styles.head} ${styles.headEnd}`}>
        <p className={styles.muted}>
          {t('monitoring.checkedAt')}: {formatInstant(data.time)}.{' '}
          {auto ? t('monitoring.auto') : t('monitoring.autoOff')}
        </p>
        <label className={styles.check}>
          <input
            type="checkbox"
            className={styles.tick}
            checked={auto}
            onChange={(e) => toggleAuto(e.target.checked)}
          />
          {t('monitoring.autoRefresh')}
        </label>
        <button
          type="button"
          className={styles.button}
          onClick={() => {
            notice.start();
            reload();
          }}
        >
          {t('monitoring.refresh')}
        </button>
        <p role="status" className={styles.visuallyHidden}>
          {notice.text}
        </p>
      </div>
      {error ? (
        <div className={styles.failure}>
          <p role="alert" className={styles.error}>
            {t('monitoring.refreshFailed')}
          </p>
        </div>
      ) : null}
      <Problems data={data} />
      <Services data={data} />
    </div>
  );
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className={styles.panel} aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      {children}
    </section>
  );
}

function problemText(code: string, d: Monitoring): string {
  switch (code) {
    case 'db_down':
    case 'access_job_stale':
      return t(`monitoring.problem.${code}`);
    case 'alerts_poller': {
      const kind = d.alerts.lastErrorKind;
      const word =
        kind && Object.hasOwn(ERROR_WORDS, kind)
          ? t(`monitoring.alertError.${kind as ErrorKind}`)
          : '';
      return fill(t('monitoring.problem.alerts_poller'), { reason: word ? ` (${word})` : '' });
    }
    case 'screens_offline':
      return fill(t('monitoring.problem.screens_offline'), {
        offline: d.screens?.offline ?? 0,
        paired: d.screens?.paired ?? 0,
      });
    case 'disk_low':
      return fill(t('monitoring.problem.disk_low'), {
        percent: d.disk.freePercent ?? '?',
        gb: d.disk.freeGb ?? '?',
      });
    case 'backup_stale':
      return d.backup.ageHours === null
        ? t('monitoring.problem.backup_never')
        : fill(t('monitoring.problem.backup_stale'), { h: d.backup.ageHours });
    default:
      return t('monitoring.unknownProblem');
  }
}
const ERROR_WORDS = {
  auth: 1,
  rate_limit: 1,
  upstream: 1,
  timeout: 1,
  network: 1,
  bad_response: 1,
} as const;
type ErrorKind = keyof typeof ERROR_WORDS;

function Problems({ data }: { data: Monitoring }) {
  // A permanent status region around the content (a list with its own role would lose its
  // items for assistive technology): the same text on the next refresh is not announced again.
  return (
    <Block title={t('monitoring.problems')}>
      <div role="status">
        {data.problems.length === 0 ? (
          <p className={styles.hint}>{t('monitoring.noProblems')}</p>
        ) : (
          <ul className={styles.plain}>
            {data.problems.map((code) => (
              <li key={code} className={styles.error}>
                {problemText(code, data)}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Block>
  );
}

const ALERT_TEXT: Record<string, MessageKey> = {
  ok: 'monitoring.status.alertsOk',
  idle: 'monitoring.status.alertsIdle',
  starting: 'monitoring.status.alertsStarting',
  no_token: 'monitoring.status.alertsNoToken',
  degraded: 'monitoring.status.alertsDegraded',
  no_data: 'monitoring.status.alertsNoData',
};
const ALERT_TONE: Record<string, string> = {
  ok: 'online',
  degraded: 'past_due',
  no_data: 'offline',
};

function Badge({ tone, children }: { tone: string; children: ReactNode }) {
  return (
    <span className={styles.badge} data-status={tone}>
      {children}
    </span>
  );
}

function Services({ data }: { data: Monitoring }) {
  const since = (iso: string | null) =>
    `${t('monitoring.lastSuccess')}: ${iso ? formatInstant(iso) : t('monitoring.never')}`;
  const job = data.accessStatusJob;
  const channel = data.notifications.channel;
  return (
    <Block title={t('monitoring.services')}>
      <dl className={own.services}>
        <dt>{t('monitoring.service.db')}</dt>
        <dd>
          <Badge tone={data.db === 'ok' ? 'online' : 'offline'}>
            {t(data.db === 'ok' ? 'monitoring.status.ok' : 'monitoring.status.down')}
          </Badge>
        </dd>

        <dt>{t('monitoring.service.job')}</dt>
        <dd>
          <Badge tone={!job.enabled ? 'never' : job.stale ? 'offline' : 'online'}>
            {!job.enabled
              ? t('monitoring.status.off')
              : job.stale
                ? t('monitoring.status.stale')
                : t('monitoring.status.ok')}
          </Badge>
          <span className={styles.muted}>{since(job.lastSuccessAt)}</span>
        </dd>

        <dt>{t('monitoring.service.alerts')}</dt>
        <dd>
          <Badge
            tone={
              (Object.hasOwn(ALERT_TONE, data.alerts.status)
                ? ALERT_TONE[data.alerts.status]
                : undefined) ?? 'never'
            }
          >
            {t(
              (Object.hasOwn(ALERT_TEXT, data.alerts.status)
                ? ALERT_TEXT[data.alerts.status]
                : undefined) ?? 'monitoring.status.alertsIdle',
            )}
          </Badge>
          <span className={styles.muted}>{since(data.alerts.lastSuccessAt)}</span>
        </dd>

        <dt>{t('monitoring.service.screens')}</dt>
        <dd>
          {data.screens ? (
            <>
              <a href="#/screens">
                {data.screens.paired} {t('monitoring.paired')}
              </a>
              <a href="#/screens?status=online">
                {data.screens.online} {t('monitoring.online')}
              </a>
              <a href="#/screens?status=offline">
                {data.screens.offline} {t('monitoring.offline')}
              </a>
            </>
          ) : (
            <Badge tone="never">{t('monitoring.screensUnknown')}</Badge>
          )}
        </dd>

        <dt>{t('monitoring.service.disk')}</dt>
        <dd>
          <Badge
            tone={
              data.disk.status === 'ok'
                ? 'online'
                : data.disk.status === 'low'
                  ? 'offline'
                  : 'never'
            }
          >
            {data.disk.status === 'ok'
              ? t('monitoring.status.diskOk')
              : data.disk.status === 'low'
                ? t('monitoring.status.diskLow')
                : t('monitoring.status.unknown')}
          </Badge>
          {data.disk.status === 'unknown' ? (
            <span className={styles.muted}>{t('monitoring.diskUnknown')}</span>
          ) : null}
          {data.disk.freePercent !== null ? (
            <span className={styles.muted}>
              {fill(t('monitoring.freeSpace'), {
                percent: data.disk.freePercent,
                gb: data.disk.freeGb ?? '?',
              })}
            </span>
          ) : null}
        </dd>

        <dt>{t('monitoring.service.backup')}</dt>
        <dd>
          <Badge
            tone={
              data.backup.status === 'ok'
                ? 'online'
                : data.backup.status === 'stale'
                  ? 'offline'
                  : 'never'
            }
          >
            {data.backup.status === 'ok'
              ? t('monitoring.status.backupOk')
              : data.backup.status === 'stale'
                ? t('monitoring.status.backupStale')
                : t('monitoring.status.unknown')}
          </Badge>
          {data.backup.status === 'unknown' ? (
            <span className={styles.muted}>{t('monitoring.backupUnknown')}</span>
          ) : null}
          {data.backup.ageHours !== null ? (
            <span className={styles.muted}>
              {fill(t('monitoring.hoursAgo'), { h: data.backup.ageHours })}
            </span>
          ) : null}
        </dd>

        <dt>{t('monitoring.service.notifications')}</dt>
        <dd>
          <Badge tone={channel === 'telegram' ? 'online' : 'never'}>
            {t(`monitoring.channel.${channel}`)}
          </Badge>
          {channel === 'console' ? (
            <span className={styles.muted}>{t('monitoring.channel.consoleHint')}</span>
          ) : channel === 'off' ? (
            <span className={styles.muted}>{t('monitoring.channel.offHint')}</span>
          ) : null}
        </dd>
      </dl>
    </Block>
  );
}
