// Pieces shared by the partner screens of the platform and of the partner's own cabinet (ADR 0050).
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { RATE_MAX_BP, rateText } from '@medtablo/shared';
import type { AccrualStatus, RateKind, Report } from '../../api/partners.js';
import { t } from '../../i18n/uk.js';
import styles from '../clients/clients.module.css';
import { formatDay, formatMoney } from '../clients/format.js';
import { Field, focusInvalid, TableBox } from '../clients/parts.js';

/** "12,5" or "12.50" per cent -> hundredths of a per cent; anything else (or over 100) = null. */
export function parseRate(text: string): number | null {
  const m = /^(\d{1,3})(?:[.,](\d{1,2}))?$/.exec(text.trim());
  if (!m) return null;
  const bp = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  return bp <= RATE_MAX_BP ? bp : null;
}

/** "2 з 3": used of the quota (a slash is read as "slash" by a screen reader). */
export const usage = (used: number, max: number): string =>
  t('partners.usage').replace('{used}', String(used)).replace('{max}', String(max));

export const formatRate = (bp: number): string => `${rateText(bp).replace('.', ',')} %`;

const BADGE: Record<AccrualStatus, string> = {
  accrued: 'past_due',
  paid: 'active',
  cancelled: 'closed',
};
export function AccrualBadge({ status }: { status: AccrualStatus }) {
  return (
    <span className={styles.badge} data-status={BADGE[status]}>
      {t(`partners.accrualStatus.${status}`)}
    </span>
  );
}

/**
 * From and to (Kyiv days, both optional); nothing is sent until "Apply". The form stays mounted when
 * the period is applied, so the focus stays on the button. A wrong range is announced at once and
 * the first date is focused.
 */
export function PeriodForm({
  from,
  to,
  onApply,
  extra,
}: {
  from: string;
  to: string;
  onApply: (from: string, to: string) => void;
  extra?: ReactNode;
}) {
  const form = useRef<HTMLFormElement>(null);
  const [a, setA] = useState(from);
  const [b, setB] = useState(to);
  const [refused, setRefused] = useState(false);
  // The period of the address changed from outside (a link, "back"): follow it.
  useEffect(() => {
    setA(from);
    setB(to);
    setRefused(false);
  }, [from, to]);
  const bad = a !== '' && b !== '' && a > b;
  function submit(e: FormEvent) {
    e.preventDefault();
    setRefused(bad);
    if (bad) return focusInvalid(form.current);
    onApply(a, b);
  }
  return (
    <form
      ref={form}
      aria-label={t('partners.period.label')}
      className={styles.filters}
      onSubmit={submit}
      noValidate
    >
      <Field label={t('partners.period.from')} invalid={refused && bad}>
        {(attrs) => (
          <input
            {...attrs}
            type="date"
            value={a}
            onChange={(e) => {
              setA(e.target.value);
              setRefused(false);
            }}
          />
        )}
      </Field>
      <Field
        label={t('partners.period.to')}
        error={refused && bad ? t('partners.period.bad') : undefined}
        alert
      >
        {(attrs) => (
          <input
            {...attrs}
            type="date"
            value={b}
            onChange={(e) => {
              setB(e.target.value);
              setRefused(false);
            }}
          />
        )}
      </Field>
      {extra}
      <button type="submit" className={styles.primary}>
        {t('partners.period.apply')}
      </button>
    </form>
  );
}

/** What period the figures below are for: a persistent status, so a change of it is read out. */
export function PeriodStatus({ from, to }: { from: string; to: string }) {
  const text =
    from || to
      ? t('partners.period.shown')
          .replace('{from}', from ? formatDay(from) : '…')
          .replace('{to}', to ? formatDay(to) : '…')
      : t('partners.period.all');
  return <p role="status">{text}</p>;
}

/** "Showing n of total": a persistent status, its text changes with the result. */
export function ShownCount({ shown, total }: { shown: number | null; total: number | null }) {
  return (
    <p role="status">
      {shown === null || total === null
        ? ''
        : t('partners.list.shown').replace('{n}', String(shown)).replace('{total}', String(total))}
    </p>
  );
}

export function ReportTable({ report, caption }: { report: Report; caption: string }) {
  const rows: AccrualStatus[] = ['accrued', 'paid', 'cancelled'];
  return (
    <div className={styles.stack}>
      <dl className={styles.facts}>
        <dt>{t('partners.report.clients')}</dt>
        <dd>
          {t('partners.report.clientsText')
            .replace('{total}', String(report.clients.total))
            .replace('{created}', String(report.clients.created))}
        </dd>
        <dt>{t('partners.report.accesses')}</dt>
        <dd>{report.accessesGranted}</dd>
        <dt>{t('partners.report.owed')}</dt>
        <dd>
          <strong>{formatMoney(report.owedKop)}</strong>
        </dd>
      </dl>
      <TableBox label={caption} cards>
        <thead>
          <tr>
            <th scope="col">{t('partners.accrual.status')}</th>
            <th scope="col">{t('partners.report.count')}</th>
            <th scope="col">{t('partners.accrual.base')}</th>
            <th scope="col">{t('partners.accrual.amount')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((s) => (
            <tr key={s}>
              <th scope="row">
                <AccrualBadge status={s} />
              </th>
              <td>{report.accruals[s].count}</td>
              <td>{formatMoney(report.accruals[s].baseKop)}</td>
              <td>{formatMoney(report.accruals[s].amountKop)}</td>
            </tr>
          ))}
        </tbody>
      </TableBox>
    </div>
  );
}

/** The columns both sides share: the platform sees more (partner, reason), the partner less. */
export interface AccrualRow {
  id: string;
  accruedOn: string;
  baseKop: number;
  rateKind: RateKind;
  rateBp: number;
  amountKop: number;
  status: AccrualStatus;
  /** null: the client was given to another partner since; the row names none. */
  organization: { name: string } | null;
  partner?: { name: string };
  reason?: string;
}

export function AccrualTable<T extends AccrualRow>({
  items,
  caption,
  showPartner = false,
  actions,
}: {
  items: T[];
  caption: string;
  showPartner?: boolean;
  actions?: (a: T) => ReactNode;
}) {
  if (items.length === 0) return <p className={styles.empty}>{t('partners.accrual.empty')}</p>;
  const showReason = items.some((a) => a.reason !== undefined);
  return (
    <TableBox label={caption} cards>
      <thead>
        <tr>
          <th scope="col">{t('partners.accrual.day')}</th>
          {showPartner ? <th scope="col">{t('partners.field.partner')}</th> : null}
          <th scope="col">{t('partners.accrual.client')}</th>
          <th scope="col">{t('partners.accrual.base')}</th>
          <th scope="col">{t('partners.accrual.rate')}</th>
          <th scope="col">{t('partners.accrual.amount')}</th>
          <th scope="col">{t('partners.accrual.status')}</th>
          {showReason ? <th scope="col">{t('partners.accrual.reason')}</th> : null}
          {actions ? <th scope="col">{t('partners.actions')}</th> : null}
        </tr>
      </thead>
      <tbody>
        {items.map((a) => (
          <tr key={a.id}>
            <th scope="row">{formatDay(a.accruedOn)}</th>
            {showPartner ? <td>{a.partner?.name}</td> : null}
            <td>{a.organization?.name ?? t('partners.accrual.moved')}</td>
            <td>{formatMoney(a.baseKop)}</td>
            <td>
              {formatRate(a.rateBp)} ({t(`partners.kind.${a.rateKind}`)})
            </td>
            <td>
              <strong>{formatMoney(a.amountKop)}</strong>
            </td>
            <td>
              <AccrualBadge status={a.status} />
            </td>
            {showReason ? <td>{a.reason}</td> : null}
            {actions ? <td>{actions(a)}</td> : null}
          </tr>
        ))}
      </tbody>
    </TableBox>
  );
}
