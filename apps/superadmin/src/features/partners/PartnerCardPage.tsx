// The card of a partner (СА-10, ADR 0050): facts, quota use, its clients, its logins, accruals and the
// report. Everything the owner alone may do is hidden for the manager; the server decides again.
// Panels: CardPanels.tsx; dialogs: CardDialogs.tsx.
import { useEffect, useRef, useState } from 'react';
import {
  partnerCard,
  type IssuedLink,
  type Partner,
  type PartnerCard,
} from '../../api/partners.js';
import { useIsOwner } from '../../app/AuthProvider.js';
import { t } from '../../i18n/uk.js';
import styles from '../clients/clients.module.css';
import { formatDay } from '../clients/format.js';
import { useHeadingFocus, useLoad, usePageTitle } from '../clients/hooks.js';
import { LoadState } from '../clients/parts.js';
import { LinkDialog } from '../team/TeamPage.js';
import { CardDialogs, type Acting } from './CardDialogs.js';
import { AccrualsPanel, ClientsPanel, UsersPanel } from './CardPanels.js';
import { formatRate, usage } from './parts.js';

type Panel = 'clients' | 'users' | 'accruals';

export function PartnerCardPage({ id, focus }: { id: string; focus: boolean }) {
  const card = useLoad(`partner:${id}`, (s) => partnerCard(id, s));
  const heading = useHeadingFocus(focus, card.data !== undefined);
  usePageTitle(card.data?.partner.name ?? t('sections.partners'));
  const owner = useIsOwner();
  const [acting, setActing] = useState<Acting | null>(null);
  const [issued, setIssued] = useState<IssuedLink | null>(null);
  const [done, setDone] = useState('');
  /** Bumped after an accrual change, so the table and the report are loaded again. */
  const [version, setVersion] = useState(0);
  // After a change the control that was pressed may be gone: the heading of its section takes the focus.
  const headings = useRef<Record<Panel, HTMLHeadingElement | null>>({
    clients: null,
    users: null,
    accruals: null,
  });
  const [focusOn, setFocusOn] = useState<{ panel: Panel; n: number } | null>(null);
  useEffect(() => {
    if (!focusOn) return;
    const timer = setTimeout(() => headings.current[focusOn.panel]?.focus(), 0);
    return () => clearTimeout(timer);
  }, [focusOn]);

  const data = card.data;
  const finish = (message: string, panel: Panel) => () => {
    setDone(message);
    card.reload();
    setVersion((v) => v + 1);
    setFocusOn((prev) => ({ panel, n: (prev?.n ?? 0) + 1 }));
  };

  return (
    <section className={styles.stack}>
      <div className={styles.head}>
        <a className={styles.back} href="#/partners">
          {t('partners.back')}
        </a>
        {data ? (
          <h2 ref={heading} tabIndex={-1}>
            {data.partner.name}
          </h2>
        ) : null}
        {data ? (
          <span
            className={styles.badge}
            data-status={data.partner.status === 'active' ? 'active' : 'suspended'}
          >
            {t(`partners.status.${data.partner.status}`)}
          </span>
        ) : null}
      </div>
      <p role="status">{done}</p>
      {data ? (
        <>
          <Facts partner={data.partner} used={data.used} />
          <div className={styles.actions}>
            <button
              type="button"
              className={styles.button}
              onClick={() => setActing({ kind: 'edit' })}
            >
              {t('partners.card.edit')}
            </button>
            {owner && data.partner.status === 'active' ? (
              <button
                type="button"
                className={styles.danger}
                onClick={() => setActing({ kind: 'suspend' })}
              >
                {t('partners.card.suspend')}
              </button>
            ) : null}
            {owner && data.partner.status === 'suspended' ? (
              <button
                type="button"
                className={styles.button}
                onClick={() => setActing({ kind: 'restore' })}
              >
                {t('partners.card.restore')}
              </button>
            ) : null}
            {owner ? (
              <button
                type="button"
                className={styles.danger}
                onClick={() => setActing({ kind: 'delete' })}
              >
                {t('partners.card.delete')}
              </button>
            ) : null}
          </div>
          <ClientsPanel
            clients={data.clients}
            headingRef={(el) => (headings.current.clients = el)}
            onAssign={() => setActing({ kind: 'assign' })}
          />
          <UsersPanel
            users={data.users}
            owner={owner}
            headingRef={(el) => (headings.current.users = el)}
            onAdd={() => setActing({ kind: 'addUser' })}
            onAct={(action, user) => setActing({ kind: 'user', action, user })}
          />
          <AccrualsPanel
            partner={data.partner}
            owner={owner}
            canAdd={data.clients.length > 0}
            version={version}
            headingRef={(el) => (headings.current.accruals = el)}
            onAdd={() => setActing({ kind: 'accrue' })}
            onSettle={(to, accrualId) => setActing({ kind: 'settle', to, id: accrualId })}
          />
          {acting ? (
            <CardDialogs
              acting={acting}
              partner={data.partner}
              clients={data.clients}
              onClose={() => setActing(null)}
              onIssued={setIssued}
              finish={finish}
            />
          ) : null}
          {issued && !acting ? (
            <LinkDialog issued={issued} onClose={() => setIssued(null)} />
          ) : null}
        </>
      ) : (
        <LoadState error={card.error} retry={card.reload} />
      )}
    </section>
  );
}

function Facts({ partner, used }: { partner: Partner; used: PartnerCard['used'] }) {
  return (
    <dl className={styles.facts}>
      <dt>{t('partners.field.contact')}</dt>
      <dd>{partner.contactEmail || t('partners.card.none')}</dd>
      <dt>{t('partners.field.note')}</dt>
      <dd>{partner.note || t('partners.card.none')}</dd>
      <dt>{t('partners.list.clients')}</dt>
      <dd>
        {usage(used.clients, partner.maxClients)}
        {used.clients > partner.maxClients ? ` — ${t('partners.card.over')}` : ''}
      </dd>
      <dt>{t('partners.list.accesses')}</dt>
      <dd>
        {usage(used.accesses, partner.maxAccesses)}
        {used.accesses > partner.maxAccesses ? ` — ${t('partners.card.over')}` : ''}
      </dd>
      <dt>{t('partners.field.scheme')}</dt>
      <dd>
        {formatRate(partner.rateBp)} ({t(`partners.kind.${partner.rateKind}`)})
      </dd>
      <dt>{t('partners.card.created')}</dt>
      <dd>{formatDay(partner.createdAt.slice(0, 10))}</dd>
    </dl>
  );
}
