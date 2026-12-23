// The three panels of the partner card: its clients, its logins, its accruals with the report.
import { useId, useState } from 'react';
import {
  partnerAccruals,
  partnerReport,
  type Partner,
  type PartnerCard,
  type PartnerUser,
} from '../../api/partners.js';
import { t } from '../../i18n/uk.js';
import styles from '../clients/clients.module.css';
import { formatDay } from '../clients/format.js';
import { useLoad } from '../clients/hooks.js';
import { LoadState, TableBox } from '../clients/parts.js';
import { AccrualTable, PeriodForm, PeriodStatus, ReportTable, ShownCount } from './parts.js';

type HeadingRef = (el: HTMLHeadingElement | null) => void;

export function ClientsPanel({
  clients,
  headingRef,
  onAssign,
}: {
  clients: PartnerCard['clients'];
  headingRef: HeadingRef;
  onAssign: () => void;
}) {
  const headId = useId();
  return (
    <section className={styles.stack} aria-labelledby={headId}>
      <div className={`${styles.head} ${styles.headEnd}`}>
        <h3 id={headId} ref={headingRef} tabIndex={-1}>
          {t('partners.clients.title')}
        </h3>
        <button type="button" className={styles.primary} onClick={onAssign}>
          {t('partners.clients.assign')}
        </button>
      </div>
      {clients.length === 0 ? (
        <p className={styles.empty}>{t('partners.clients.empty')}</p>
      ) : (
        <TableBox label={t('partners.clients.caption')} cards>
          <thead>
            <tr>
              <th scope="col">{t('partners.accrual.client')}</th>
              <th scope="col">{t('partners.clients.accesses')}</th>
              <th scope="col">{t('partners.card.created')}</th>
            </tr>
          </thead>
          <tbody>
            {clients.map((c) => (
              <tr key={c.id}>
                <th scope="row">
                  <a href={`#/clients/${encodeURIComponent(c.id)}`}>{c.name}</a>
                </th>
                <td>{c.accesses}</td>
                <td>{formatDay(c.createdAt.slice(0, 10))}</td>
              </tr>
            ))}
          </tbody>
        </TableBox>
      )}
    </section>
  );
}

export function UsersPanel({
  users,
  owner,
  headingRef,
  onAdd,
  onAct,
}: {
  users: PartnerUser[];
  owner: boolean;
  headingRef: HeadingRef;
  onAdd: () => void;
  onAct: (action: 'disable' | 'enable' | 'reset', user: PartnerUser) => void;
}) {
  const headId = useId();
  return (
    <section className={styles.stack} aria-labelledby={headId}>
      <div className={`${styles.head} ${styles.headEnd}`}>
        <h3 id={headId} ref={headingRef} tabIndex={-1}>
          {t('partners.user.title')}
        </h3>
        {owner ? (
          <button type="button" className={styles.primary} onClick={onAdd}>
            {t('partners.user.add')}
          </button>
        ) : null}
      </div>
      {users.length === 0 ? (
        <p className={styles.empty}>{t('partners.user.empty')}</p>
      ) : (
        <TableBox label={t('partners.user.caption')} cards>
          <thead>
            <tr>
              <th scope="col">{t('partners.user.email')}</th>
              <th scope="col">{t('partners.user.name')}</th>
              <th scope="col">{t('partners.field.status')}</th>
              {owner ? <th scope="col">{t('partners.actions')}</th> : null}
            </tr>
          </thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id}>
                <th scope="row">{u.email}</th>
                <td>{u.name}</td>
                <td>
                  <span
                    className={styles.badge}
                    data-status={
                      u.state === 'active'
                        ? 'active'
                        : u.state === 'pending'
                          ? 'past_due'
                          : 'suspended'
                    }
                  >
                    {t(`partners.user.states.${u.state}`)}
                  </span>
                </td>
                {owner ? (
                  <td>
                    <div className={styles.actions}>
                      {u.state === 'disabled' ? (
                        <button
                          type="button"
                          className={styles.button}
                          aria-label={`${t('partners.user.enable')}: ${u.email}`}
                          onClick={() => onAct('enable', u)}
                        >
                          {t('partners.user.enable')}
                        </button>
                      ) : (
                        <button
                          type="button"
                          className={styles.button}
                          aria-label={`${t('partners.user.disable')}: ${u.email}`}
                          onClick={() => onAct('disable', u)}
                        >
                          {t('partners.user.disable')}
                        </button>
                      )}
                      <button
                        type="button"
                        className={styles.button}
                        aria-label={`${t('partners.user.reset')}: ${u.email}`}
                        onClick={() => onAct('reset', u)}
                      >
                        {u.state === 'pending'
                          ? t('partners.user.newLink')
                          : t('partners.user.reset')}
                      </button>
                    </div>
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </TableBox>
      )}
    </section>
  );
}

export function AccrualsPanel({
  partner,
  owner,
  canAdd,
  version,
  headingRef,
  onAdd,
  onSettle,
}: {
  partner: Partner;
  owner: boolean;
  canAdd: boolean;
  version: number;
  headingRef: HeadingRef;
  onAdd: () => void;
  onSettle: (to: 'paid' | 'cancel', id: string) => void;
}) {
  const headId = useId();
  const whyId = useId();
  const [period, setPeriod] = useState({ from: '', to: '' });
  const params = new URLSearchParams();
  if (period.from) params.set('from', period.from);
  if (period.to) params.set('to', period.to);
  const key = `${partner.id}:${params.toString()}:${version}`;
  const list = useLoad(`acc:${key}`, (s) => partnerAccruals(partner.id, params, s));
  const report = useLoad(`rep:${key}`, (s) => partnerReport(partner.id, params, s));
  const shownList = list.data ?? list.previous;
  const shownReport = report.data ?? report.previous;
  return (
    <section className={styles.stack} aria-labelledby={headId}>
      <div className={`${styles.head} ${styles.headEnd}`}>
        <h3 id={headId} ref={headingRef} tabIndex={-1}>
          {t('partners.accrual.title')}
        </h3>
        <button
          type="button"
          className={styles.primary}
          aria-disabled={!canAdd}
          {...(canAdd ? {} : { 'aria-describedby': whyId, 'data-unavailable': true })}
          onClick={() => {
            if (canAdd) onAdd();
          }}
        >
          {t('partners.accrual.add')}
        </button>
        {canAdd ? null : (
          <span id={whyId} className={styles.hint}>
            {t('partners.accrual.needClient')}
          </span>
        )}
      </div>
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
        <ShownCount
          shown={shownList ? shownList.items.length : null}
          total={shownList ? shownList.total : null}
        />
        {shownList ? (
          <AccrualTable
            items={shownList.items}
            caption={t('partners.accrual.caption')}
            actions={
              owner
                ? (a) =>
                    a.status === 'accrued' ? (
                      <div className={styles.actions}>
                        <button
                          type="button"
                          className={styles.primary}
                          aria-label={`${t('partners.accrual.markPaid')}: ${a.organization?.name ?? ''} ${a.accruedOn}`}
                          onClick={() => onSettle('paid', a.id)}
                        >
                          {t('partners.accrual.markPaid')}
                        </button>
                        <button
                          type="button"
                          className={styles.button}
                          aria-label={`${t('partners.accrual.cancel')}: ${a.organization?.name ?? ''} ${a.accruedOn}`}
                          onClick={() => onSettle('cancel', a.id)}
                        >
                          {t('partners.accrual.cancel')}
                        </button>
                      </div>
                    ) : null
                : undefined
            }
          />
        ) : (
          <LoadState error={list.error} retry={list.reload} />
        )}
      </div>
      {shownList && shownList.total > shownList.items.length ? (
        <p className={styles.hint}>{t('partners.accrual.more')}</p>
      ) : null}
    </section>
  );
}
