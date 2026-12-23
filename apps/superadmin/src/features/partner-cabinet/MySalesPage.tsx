// «Мої продажі» of a partner (ДП-10, P6.4, ADR 0050): quota, scheme, report of a period, accruals.
import { useState } from 'react';
import { myAccruals, myReport, overview } from '../../api/partners.js';
import { t } from '../../i18n/uk.js';
import styles from '../clients/clients.module.css';
import { useLoad, usePageTitle } from '../clients/hooks.js';
import { LoadState } from '../clients/parts.js';
import {
  AccrualTable,
  PeriodForm,
  PeriodStatus,
  ReportTable,
  ShownCount,
  formatRate,
  usage,
} from '../partners/parts.js';

export function MySalesPage() {
  usePageTitle(t('sections.mySales'));
  const [period, setPeriod] = useState({ from: '', to: '' });
  const params = new URLSearchParams();
  if (period.from) params.set('from', period.from);
  if (period.to) params.set('to', period.to);
  const key = params.toString();
  const info = useLoad('overview', overview);
  const report = useLoad(`my-report:${key}`, (s) => myReport(params, s));
  const list = useLoad(`my-acc:${key}`, (s) => myAccruals(params, s));
  const shownReport = report.data ?? report.previous;
  const shownList = list.data ?? list.previous;
  return (
    <section className={styles.stack}>
      <h2 className={styles.visuallyHidden}>{t('partners.sales.title')}</h2>
      {info.data ? (
        <dl className={styles.facts}>
          <dt>{t('partners.list.clients')}</dt>
          <dd>{usage(info.data.partner.used.clients, info.data.partner.quota.maxClients)}</dd>
          <dt>{t('partners.list.accesses')}</dt>
          <dd>{usage(info.data.partner.used.accesses, info.data.partner.quota.maxAccesses)}</dd>
          <dt>{t('partners.field.scheme')}</dt>
          <dd>
            {formatRate(info.data.partner.scheme.rateBp)} (
            {t(`partners.kind.${info.data.partner.scheme.kind}`)})
          </dd>
        </dl>
      ) : (
        <LoadState error={info.error} retry={info.reload} />
      )}
      <PeriodForm
        from={period.from}
        to={period.to}
        onApply={(from, to) => setPeriod({ from, to })}
      />
      <PeriodStatus from={period.from} to={period.to} />
      <div aria-busy={report.loading || list.loading}>
        {shownReport ? (
          <ReportTable report={shownReport} caption={t('partners.report.caption')} />
        ) : (
          <LoadState error={report.error} retry={report.reload} />
        )}
        <h3>{t('partners.accrual.title')}</h3>
        <ShownCount
          shown={shownList ? shownList.items.length : null}
          total={shownList ? shownList.total : null}
        />
        {shownList ? (
          <>
            <AccrualTable items={shownList.items} caption={t('partners.accrual.caption')} />
            {shownList.total > shownList.items.length ? (
              <p className={styles.hint}>{t('partners.accrual.more')}</p>
            ) : null}
          </>
        ) : (
          <LoadState error={list.error} retry={list.reload} />
        )}
      </div>
    </section>
  );
}
