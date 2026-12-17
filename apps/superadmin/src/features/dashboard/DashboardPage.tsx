// СА-1: the first page after sign-in. Figures and short lists only; every number links to the list
// that explains it. Each block stands alone: a block the server could not read says so and the
// others stay (the response has null for it).
import { useId, type ReactNode } from 'react';
import { ACCESS_STATUSES, loadDashboard, type Dashboard } from '../../api/dashboard.js';
import { t, type MessageKey } from '../../i18n/uk.js';
import styles from '../clients/clients.module.css';
import { formatDay, formatInstant } from '../clients/format.js';
import { useLoad, useRefreshNotice } from '../clients/hooks.js';
import { LoadState, TableBox } from '../clients/parts.js';
import { actionName } from '../journal/values.js';
import own from './dashboard.module.css';

export function DashboardPage() {
  const { data, error, reload } = useLoad('dashboard', loadDashboard);
  const notice = useRefreshNotice(data, data?.generatedAt, error, t('dashboard.updatedAtTime'));
  if (!data) return <LoadState error={error} retry={reload} />;
  return (
    <div className={`${styles.stack} ${own.page}`}>
      <div className={`${styles.head} ${styles.headEnd}`}>
        <p className={styles.muted}>
          {t('dashboard.updatedAt')}: {formatInstant(data.generatedAt)}
        </p>
        <button
          type="button"
          className={styles.button}
          onClick={() => {
            notice.start();
            reload();
          }}
        >
          {t('dashboard.refresh')}
        </button>
        <p role="status" className={styles.visuallyHidden}>
          {notice.text}
        </p>
      </div>
      {error ? (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      ) : null}
      <ClientsBlock data={data.clients} />
      <div className={own.columns}>
        <ExpiringBlock data={data.expiring} />
        <div className={styles.stack}>
          <ScreensBlock data={data.screens} />
          <ServicesBlock data={data.services} />
        </div>
      </div>
      {data.events !== undefined ? <EventsBlock data={data.events} /> : null}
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

const Failed = () => (
  <p role="alert" className={styles.error}>
    {t('dashboard.blockFailed')}
  </p>
);

function Figure({
  label,
  value,
  href,
  status,
}: {
  label: string;
  value: number;
  href?: string;
  status?: string;
}) {
  const body = (
    <>
      <span className={styles.statLabel}>{label}</span>
      <span className={styles.statValue}>{value}</span>
    </>
  );
  return (
    <li className={own.figure} data-status={status}>
      {href ? (
        <a className={own.figureBody} href={href}>
          {body}
        </a>
      ) : (
        <span className={own.figureBody}>{body}</span>
      )}
    </li>
  );
}

function ClientsBlock({ data }: { data: Dashboard['clients'] }) {
  if (!data) {
    return (
      <Block title={t('dashboard.clients.title')}>
        <Failed />
      </Block>
    );
  }
  return (
    <Block title={t('dashboard.clients.title')}>
      <ul className={own.figures} aria-label={t('dashboard.clients.title')}>
        {ACCESS_STATUSES.map((s) => (
          <Figure
            key={s}
            status={s}
            label={t(`clients.status.${s}`)}
            value={data.byStatus[s]}
            href={`#/clients?status=${s}`}
          />
        ))}
        <Figure label={t('dashboard.clients.withoutAccess')} value={data.withoutAccess} />
        <Figure label={t('dashboard.clients.total')} value={data.total} href="#/clients" />
      </ul>
      <p className={styles.hint}>
        {data.total === 0 ? t('dashboard.clients.empty') : t('dashboard.clients.hint')}
      </p>
    </Block>
  );
}

function left(days: number): string {
  return days === 0
    ? t('dashboard.expiring.today')
    : t('dashboard.expiring.inDays').replace('{n}', String(days));
}

function ExpiringBlock({ data }: { data: Dashboard['expiring'] }) {
  const title = t('dashboard.expiring.title');
  if (!data) {
    return (
      <Block title={title}>
        <Failed />
      </Block>
    );
  }
  return (
    <Block title={title}>
      <ul className={own.figures} aria-label={title}>
        <Figure label={t('dashboard.expiring.within7')} value={data.within7} />
        <Figure label={t('dashboard.expiring.within30')} value={data.within30} />
      </ul>
      {data.items.length === 0 ? (
        <p className={styles.empty}>{t('dashboard.expiring.empty')}</p>
      ) : (
        <>
          <TableBox label={t('dashboard.expiring.listLabel')} cards>
            <thead>
              <tr>
                {(['client', 'product', 'status', 'endsOn', 'left'] as const).map((k) => (
                  <th key={k} scope="col">
                    {t(`dashboard.expiring.column.${k}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.items.map((i, n) => (
                <tr key={`${n}-${i.clientId}-${i.product}`}>
                  <th scope="row" className={styles.wide}>
                    <a
                      className={styles.clamp}
                      href={`#/clients/${encodeURIComponent(i.clientId)}`}
                      title={i.client}
                    >
                      {i.client}
                    </a>
                  </th>
                  <td>{i.product}</td>
                  <td>
                    <span className={styles.badge} data-status={i.status}>
                      {t(`clients.status.${i.status}`)}
                    </span>
                  </td>
                  <td className={styles.nowrap}>{formatDay(i.endsOn)}</td>
                  <td className={styles.nowrap}>{left(i.daysLeft)}</td>
                </tr>
              ))}
            </tbody>
          </TableBox>
          {data.within30 > data.items.length ? (
            <p className={styles.hint}>
              {t('dashboard.expiring.more')
                .replace('{shown}', String(data.items.length))
                .replace('{total}', String(data.within30))}
            </p>
          ) : null}
        </>
      )}
    </Block>
  );
}

function ScreensBlock({ data }: { data: Dashboard['screens'] }) {
  const title = t('dashboard.screens.title');
  if (!data) {
    return (
      <Block title={title}>
        <Failed />
      </Block>
    );
  }
  return (
    <Block title={title}>
      <ul className={own.figures} aria-label={title}>
        <Figure label={t('dashboard.screens.paired')} value={data.paired} href="#/screens" />
        <Figure
          status="active"
          label={t('dashboard.screens.online')}
          value={data.online}
          href="#/screens?status=online"
        />
        <Figure
          status="suspended"
          label={t('dashboard.screens.offline')}
          value={data.offline}
          href="#/screens?status=offline"
        />
      </ul>
      {data.paired === 0 ? <p className={styles.hint}>{t('dashboard.screens.empty')}</p> : null}
    </Block>
  );
}

const ALERT_TEXT: Record<string, MessageKey> = {
  ok: 'dashboard.services.alertsOk',
  idle: 'dashboard.services.alertsIdle',
  starting: 'dashboard.services.alertsStarting',
  no_token: 'dashboard.services.alertsNoToken',
  degraded: 'dashboard.services.alertsDegraded',
  no_data: 'dashboard.services.alertsNoData',
};
const ALERT_TONE: Record<string, string> = {
  ok: 'online',
  degraded: 'past_due',
  no_data: 'offline',
};

function ServicesBlock({ data }: { data: Dashboard['services'] }) {
  const title = t('dashboard.services.title');
  if (!data) {
    return (
      <Block title={title}>
        <Failed />
      </Block>
    );
  }
  const since = (iso: string | null) =>
    `${t('dashboard.services.lastSuccess')}: ${iso ? formatInstant(iso) : t('dashboard.services.never')}`;
  const job = data.accessStatusJob;
  return (
    <Block title={title}>
      <dl className={own.services}>
        <dt>{t('dashboard.services.db')}</dt>
        <dd>
          <span className={styles.badge} data-status={data.db === 'ok' ? 'online' : 'offline'}>
            {t(data.db === 'ok' ? 'dashboard.services.ok' : 'dashboard.services.down')}
          </span>
        </dd>
        <dt>{t('dashboard.services.job')}</dt>
        <dd>
          <span
            className={styles.badge}
            data-status={!job.enabled ? 'never' : job.stale ? 'offline' : 'online'}
          >
            {!job.enabled
              ? t('dashboard.services.jobOff')
              : job.stale
                ? t('dashboard.services.stale')
                : t('dashboard.services.ok')}
          </span>
          <span className={styles.muted}>{since(job.lastSuccessAt)}</span>
        </dd>
        <dt>{t('dashboard.services.alerts')}</dt>
        <dd>
          <span className={styles.badge} data-status={ALERT_TONE[data.alerts.status] ?? 'never'}>
            {t(ALERT_TEXT[data.alerts.status] ?? 'dashboard.services.alertsIdle')}
          </span>
          <span className={styles.muted}>{since(data.alerts.lastSuccessAt)}</span>
        </dd>
      </dl>
      {data.problems.length > 0 ? (
        <p role="status" className={styles.error}>
          {t('dashboard.services.problems')}
        </p>
      ) : null}
    </Block>
  );
}

function EventsBlock({ data }: { data: NonNullable<Dashboard['events']> | null }) {
  const title = t('dashboard.events.title');
  if (!data) {
    return (
      <Block title={title}>
        <Failed />
      </Block>
    );
  }
  const dash = t('clients.field.notSet');
  return (
    <Block title={title}>
      {data.items.length === 0 ? (
        <p className={styles.empty}>{t('dashboard.events.empty')}</p>
      ) : (
        <TableBox label={t('dashboard.events.listLabel')} cards>
          <thead>
            <tr>
              {(['at', 'actor', 'action', 'client', 'reason'] as const).map((k) => (
                <th key={k} scope="col">
                  {t(`dashboard.events.column.${k}`)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.items.map((e) => (
              <tr key={e.id}>
                <td className={styles.nowrap}>{formatInstant(e.at)}</td>
                <td>{e.actor}</td>
                <th scope="row">{actionName(e.action)}</th>
                <td className={styles.wide}>
                  {e.client ? (
                    <a
                      className={styles.clamp}
                      href={`#/clients/${encodeURIComponent(e.client.id)}`}
                      title={e.client.name}
                    >
                      {e.client.name}
                    </a>
                  ) : (
                    dash
                  )}
                </td>
                <td className={styles.wide}>{e.reason ?? dash}</td>
              </tr>
            ))}
          </tbody>
        </TableBox>
      )}
      <p>
        <a href="#/journal">{t('dashboard.events.all')}</a>
      </p>
    </Block>
  );
}
