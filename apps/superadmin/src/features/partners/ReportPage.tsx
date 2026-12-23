import { allPartnersReport } from '../../api/partners.js';
import { t } from '../../i18n/uk.js';
import styles from '../clients/clients.module.css';
import { formatMoney } from '../clients/format.js';
import { useHeadingFocus, useLoad, usePageTitle } from '../clients/hooks.js';
import { LoadState, TableBox } from '../clients/parts.js';
import { PeriodForm, PeriodStatus, formatRate } from './parts.js';

export function ReportPage({ query, focus }: { query: string; focus: boolean }) {
  const given = new URLSearchParams(query);
  const params = new URLSearchParams();
  for (const key of ['from', 'to']) if (given.get(key)) params.set(key, given.get(key)!);
  const report = useLoad(`report:${params.toString()}`, (s) => allPartnersReport(params, s));
  const shown = report.data ?? report.previous;
  const heading = useHeadingFocus(focus);
  usePageTitle(t('partners.report.title'));
  const apply = (from: string, to: string) => {
    const next = new URLSearchParams();
    if (from) next.set('from', from);
    if (to) next.set('to', to);
    const text = next.toString();
    window.location.hash = text ? `#/partners/report?${text}` : '#/partners/report';
  };
  return (
    <section className={styles.stack}>
      <div className={styles.head}>
        <a className={styles.back} href="#/partners">
          {t('partners.back')}
        </a>
        <h2 ref={heading} tabIndex={-1}>
          {t('partners.report.title')}
        </h2>
      </div>
      <PeriodForm from={params.get('from') ?? ''} to={params.get('to') ?? ''} onApply={apply} />
      <PeriodStatus from={params.get('from') ?? ''} to={params.get('to') ?? ''} />
      {shown ? (
        <div aria-busy={report.loading}>
          <TableBox label={t('partners.report.caption')} cards>
            <thead>
              <tr>
                <th scope="col">{t('partners.field.partner')}</th>
                <th scope="col">{t('partners.field.scheme')}</th>
                <th scope="col">{t('partners.report.clientsTotal')}</th>
                <th scope="col">{t('partners.report.clientsNew')}</th>
                <th scope="col">{t('partners.report.accesses')}</th>
                <th scope="col">{t('partners.accrualStatus.accrued')}</th>
                <th scope="col">{t('partners.accrualStatus.paid')}</th>
                <th scope="col">{t('partners.accrualStatus.cancelled')}</th>
              </tr>
            </thead>
            <tbody>
              {shown.items.map((it) => (
                <tr key={it.partner.id}>
                  <th scope="row">
                    <a href={`#/partners/${encodeURIComponent(it.partner.id)}`}>
                      {it.partner.name}
                    </a>
                  </th>
                  <td>
                    {formatRate(it.partner.rateBp)} ({t(`partners.kind.${it.partner.rateKind}`)})
                  </td>
                  <td>{it.clients.total}</td>
                  <td>{it.clients.created}</td>
                  <td>{it.accessesGranted}</td>
                  <td>{formatMoney(it.accruals.accrued.amountKop)}</td>
                  <td>{formatMoney(it.accruals.paid.amountKop)}</td>
                  <td>{formatMoney(it.accruals.cancelled.amountKop)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row" colSpan={5}>
                  {t('partners.report.total')}
                </th>
                <td>{formatMoney(shown.total.accrued.amountKop)}</td>
                <td>{formatMoney(shown.total.paid.amountKop)}</td>
                <td>{formatMoney(shown.total.cancelled.amountKop)}</td>
              </tr>
            </tfoot>
          </TableBox>
        </div>
      ) : (
        <LoadState error={report.error} retry={report.reload} />
      )}
    </section>
  );
}
