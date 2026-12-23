// A client of the partner: facts, the accesses, "grant a trial" and "invite the owner".
import { useId, useState } from 'react';
import { myClient, myOptions, type MyClientCard } from '../../api/partners.js';
import { t } from '../../i18n/uk.js';
import styles from '../clients/clients.module.css';
import { formatDay } from '../clients/format.js';
import { useHeadingFocus, useLoad, usePageTitle } from '../clients/hooks.js';
import { LoadState, TableBox } from '../clients/parts.js';
import { GrantDialog, InviteDialog } from './MyDialogs.js';

export function MyClientCardPage({
  id,
  focus,
  created,
}: {
  id: string;
  focus: boolean;
  created: boolean;
}) {
  const card = useLoad(`mine-card:${id}`, (s) => myClient(id, s));
  // Loaded before the dialog opens: no empty form that fills in later.
  const options = useLoad('my-options', myOptions);
  const heading = useHeadingFocus(focus, card.data !== undefined);
  usePageTitle(card.data?.client.name ?? t('sections.myClients'));
  const [acting, setActing] = useState<'grant' | 'invite' | null>(null);
  const [done, setDone] = useState('');
  const whyId = useId();
  if (!card.data) return <LoadState error={card.error} retry={card.reload} />;
  const { client, accesses } = card.data;
  const ready = options.data !== undefined;
  return (
    <section className={styles.stack}>
      <div className={styles.head}>
        <a className={styles.back} href="#/my-clients">
          {t('partners.my.back')}
        </a>
        <h2 ref={heading} tabIndex={-1}>
          {client.name}
          {created ? (
            <span className={styles.visuallyHidden}>. {t('partners.my.createdHidden')}</span>
          ) : null}
        </h2>
      </div>
      <p role="status">{done || (created ? t('partners.my.created') : '')}</p>
      <dl className={styles.facts}>
        <dt>{t('partners.my.edrpou')}</dt>
        <dd>{client.edrpou ?? '—'}</dd>
        <dt>{t('partners.my.person')}</dt>
        <dd>{client.contacts.person ?? '—'}</dd>
        <dt>{t('partners.my.phone')}</dt>
        <dd>{client.contacts.phone ?? '—'}</dd>
        <dt>{t('partners.my.email')}</dt>
        <dd>{client.contacts.email ?? '—'}</dd>
      </dl>
      <div className={styles.actions}>
        <button
          type="button"
          className={styles.primary}
          aria-disabled={!ready}
          {...(ready ? {} : { 'aria-describedby': whyId, 'data-unavailable': true })}
          onClick={() => {
            if (ready) setActing('grant');
          }}
        >
          {t('partners.my.grant')}
        </button>
        <button type="button" className={styles.button} onClick={() => setActing('invite')}>
          {t('partners.my.invite')}
        </button>
        {ready ? null : (
          <span id={whyId} className={styles.hint}>
            {options.error ?? t('partners.my.grantLoading')}
          </span>
        )}
      </div>
      <AccessTable accesses={accesses} />
      {acting === 'grant' && options.data ? (
        <GrantDialog
          id={id}
          options={options.data}
          onClose={() => setActing(null)}
          onDone={() => {
            setDone(t('partners.my.granted'));
            card.reload();
          }}
        />
      ) : null}
      {acting === 'invite' ? (
        <InviteDialog
          id={id}
          onClose={() => setActing(null)}
          onDone={() => setDone(t('partners.my.invited'))}
        />
      ) : null}
    </section>
  );
}

function AccessTable({ accesses }: { accesses: MyClientCard['accesses'] }) {
  if (accesses.length === 0) return <p className={styles.empty}>{t('partners.my.noAccess')}</p>;
  return (
    <TableBox label={t('partners.my.accessCaption')} cards>
      <thead>
        <tr>
          <th scope="col">{t('partners.my.product')}</th>
          <th scope="col">{t('partners.my.plan')}</th>
          <th scope="col">{t('partners.accrual.status')}</th>
          <th scope="col">{t('partners.my.period')}</th>
          <th scope="col">{t('partners.my.limits')}</th>
          <th scope="col">{t('partners.field.note')}</th>
        </tr>
      </thead>
      <tbody>
        {accesses.map((a) => (
          <tr key={a.id}>
            <th scope="row">{a.productName}</th>
            <td>{a.planName ?? '—'}</td>
            <td>
              <span className={styles.badge} data-status={a.status}>
                {t(`clients.status.${a.status}`)}
              </span>
            </td>
            <td>
              {formatDay(a.startsOn)} — {a.endsOn ? formatDay(a.endsOn) : '…'}
            </td>
            <td>
              {t('partners.my.limitsText')
                .replace('{screens}', String(a.limits.screens))
                .replace('{branches}', String(a.limits.branches))
                .replace('{users}', String(a.limits.users))}
            </td>
            <td>{a.note || '—'}</td>
          </tr>
        ))}
      </tbody>
    </TableBox>
  );
}
