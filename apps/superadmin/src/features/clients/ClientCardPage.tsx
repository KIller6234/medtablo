// The client card (СА-2, ДП-12): addresses, accesses, caps, branches, screens, users, history.
import { useEffect, useState } from 'react';
import {
  accessSchedule,
  clientCard,
  type AccessSchedule,
  formOptions,
  type Access,
  type Branch,
  type ClientCard,
  type FormOptions,
} from '../../api/clients.js';
import { t } from '../../i18n/uk.js';
import styles from './clients.module.css';
import { useCanImpersonate, useIsOwner } from '../../app/AuthProvider.js';
import {
  BranchDialog,
  DeleteClientDialog,
  ExtendDialog,
  ImpersonateDialog,
  InviteOwnerDialog,
  RevokeOwnerInvitationDialog,
  LimitsDialog,
  OwnerDialog,
  StatusDialog,
} from './dialogs.js';
import { BrandingSection } from '../branding/BrandingSection.js';
import { formatDay, formatInstant, formatMoney } from './format.js';
import { HistorySection } from './HistorySection.js';
import { useHeadingFocus, useLoad, usePageTitle } from './hooks.js';
import { LoadState, TableBox } from './parts.js';
import { ClientPartnerDialog } from '../partners/dialogs.js';
import { usePartnerOptions } from '../partners/usePartnerOptions.js';

type Open =
  | { kind: 'extend' | 'status'; access: Access }
  | { kind: 'limits' }
  | { kind: 'impersonate' }
  | { kind: 'delete' }
  | { kind: 'partner' }
  | { kind: 'inviteOwner' }
  | { kind: 'revokeInvite' }
  | { kind: 'branch'; branch: Branch | null }
  | { kind: 'owner'; user: ClientCard['users'][number] };

export function ClientCardPage({ id, focus }: { id: string; focus: boolean }) {
  const options = useLoad('options', formOptions);
  const card = useLoad(id, (signal) => clientCard(id, signal));
  const heading = useHeadingFocus(focus);
  usePageTitle(card.data?.client.name ?? t('clients.card.title'));

  return (
    <section className={styles.stack}>
      <a className={styles.back} href="#/clients">
        {t('clients.back')}
      </a>
      <h2 ref={heading} tabIndex={-1}>
        {card.data?.client.name ?? t('clients.card.title')}
      </h2>
      {card.data && options.data ? (
        <Card card={card.data} options={options.data} reload={card.reload} loadError={card.error} />
      ) : (
        <LoadState
          error={card.error ?? options.error}
          retry={() => {
            card.reload();
            options.reload();
          }}
        />
      )}
    </section>
  );
}

function Card({
  card,
  options,
  reload,
  loadError,
}: {
  card: ClientCard;
  options: FormOptions;
  reload: () => void;
  loadError: string | undefined;
}) {
  const { client } = card;
  const partners = usePartnerOptions();
  const partnerName = partners.find((p) => p.id === client.partnerId)?.name;
  const canImpersonate = useCanImpersonate();
  const isOwner = useIsOwner();
  const openAccess = card.accesses.some((a) => a.status !== 'closed');
  const [open, setOpen] = useState<Open | null>(null);
  const [notice, setNotice] = useState('');
  /** Counts the changes made here: the history reloads with each. */
  const [revision, setRevision] = useState(0);

  const done = (message: string = t('clients.saved')) => {
    setNotice(message);
    setRevision((n) => n + 1);
    reload();
  };
  const close = () => setOpen(null);
  const show = (next: Open) => {
    setNotice('');
    setOpen(next);
  };
  const contacts = [client.contacts.person, client.contacts.phone, client.contacts.email]
    .filter(Boolean)
    .join(', ');
  const cap = (n: number | null) => (n === null ? t('clients.card.unlimited') : String(n));

  return (
    <>
      <p role="status" className={notice ? styles.notice : undefined}>
        {notice}
      </p>
      {loadError ? <LoadState error={loadError} retry={reload} /> : null}
      {canImpersonate ? (
        <div className={styles.row}>
          <button
            type="button"
            className={styles.button}
            onClick={() => show({ kind: 'impersonate' })}
          >
            {t('clients.impersonate.button')}
          </button>
        </div>
      ) : null}
      <div className={styles.panel}>
        <dl className={styles.facts}>
          <dt>{t('clients.field.edrpou')}</dt>
          <dd>{client.edrpou ?? t('clients.field.notSet')}</dd>
          <dt>{t('clients.field.region')}</dt>
          <dd>{options.regions[client.region]}</dd>
          <dt>{t('clients.field.contacts')}</dt>
          <dd>{contacts || t('clients.field.notSet')}</dd>
          <dt>{t('clients.field.created')}</dt>
          <dd>{formatInstant(client.createdAt)}</dd>
          <dt>{t('clients.field.partner')}</dt>
          <dd>
            {client.partnerId
              ? (partnerName ?? t('clients.field.notSet'))
              : t('clients.list.noPartner')}{' '}
            <button
              type="button"
              className={styles.button}
              onClick={() => show({ kind: 'partner' })}
            >
              {t('clients.card.changePartner')}
            </button>
          </dd>
        </dl>
      </div>

      <div className={styles.panel}>
        <h3>{t('clients.card.addresses')}</h3>
        <Addresses addresses={card.addresses} />
      </div>

      <div className={styles.panel}>
        <div className={styles.head}>
          <h3>{t('clients.access.title')}</h3>
          <a className={styles.primary} href={`#/clients/${encodeURIComponent(client.id)}/grant`}>
            {t('clients.access.grant')}
          </a>
        </div>
        <Accesses card={card} show={show} revision={revision} />
      </div>

      <div className={styles.panel}>
        <div className={styles.head}>
          <h3>{t('clients.card.limits')}</h3>
          <button type="button" className={styles.button} onClick={() => show({ kind: 'limits' })}>
            {t('clients.card.editLimits')}
          </button>
        </div>
        <dl className={styles.facts}>
          <dt>{t('clients.card.maxBranches')}</dt>
          <dd>{cap(client.maxBranches)}</dd>
          <dt>{t('clients.card.maxScreens')}</dt>
          <dd>{cap(client.maxScreens)}</dd>
          <dt>{t('clients.card.maxUsers')}</dt>
          <dd>{cap(client.maxUsers)}</dd>
          <dt>{t('clients.card.slug')}</dt>
          <dd>{client.slug ?? t('clients.field.notSet')}</dd>
        </dl>
      </div>

      <div className={styles.panel}>
        <div className={styles.head}>
          <h3>{t('clients.card.branches')}</h3>
          <button
            type="button"
            className={styles.button}
            onClick={() => show({ kind: 'branch', branch: null })}
          >
            {t('clients.card.addBranch')}
          </button>
        </div>
        {card.branches.length === 0 ? (
          <p className={styles.empty}>{t('clients.card.noBranches')}</p>
        ) : (
          <TableBox label={t('clients.card.branches')} cards>
            <thead>
              <tr>
                <th scope="col">{t('clients.field.name')}</th>
                <th scope="col">{t('clients.field.address')}</th>
                <th scope="col">{t('clients.field.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {card.branches.map((b) => (
                <tr key={b.id}>
                  <th scope="row">{b.name}</th>
                  <td>{b.address || t('clients.field.notSet')}</td>
                  <td>
                    <button
                      type="button"
                      className={styles.button}
                      aria-label={`${t('clients.card.editBranch')}: ${b.name}`}
                      onClick={() => show({ kind: 'branch', branch: b })}
                    >
                      {t('clients.card.editBranch')}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </TableBox>
        )}
      </div>

      <div className={styles.panel}>
        <BrandingSection clientId={client.id} onDone={done} />
      </div>

      <div className={styles.panel}>
        <h3>{t('clients.card.screens')}</h3>
        {card.screens.length === 0 ? (
          <p className={styles.empty}>{t('clients.card.noScreens')}</p>
        ) : (
          <TableBox label={t('clients.card.screens')} cards>
            <thead>
              <tr>
                {(['name', 'branch', 'floor', 'lastSeen'] as const).map((key) => (
                  <th key={key} scope="col">
                    {t(`clients.field.${key}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {card.screens.map((s) => (
                <tr key={s.id}>
                  <th scope="row">{s.name}</th>
                  <td>
                    {card.branches.find((b) => b.id === s.branchId)?.name ??
                      t('clients.field.notSet')}
                  </td>
                  <td>{s.floor ?? t('clients.card.allFloors')}</td>
                  <td>
                    {!s.paired
                      ? t('clients.card.unpaired')
                      : s.lastSeenAt
                        ? formatInstant(s.lastSeenAt)
                        : t('clients.card.never')}
                  </td>
                </tr>
              ))}
            </tbody>
          </TableBox>
        )}
      </div>

      <div className={styles.panel}>
        <h3>{t('clients.card.users')}</h3>
        {card.users.some((u) => u.role === 'owner') ? null : (
          <div className={styles.row}>
            <button
              type="button"
              className={styles.button}
              onClick={() => show({ kind: 'inviteOwner' })}
            >
              {t('clients.inviteOwner.button')}
            </button>
            <button
              type="button"
              className={styles.button}
              onClick={() => show({ kind: 'revokeInvite' })}
            >
              {t('clients.inviteOwner.revokeButton')}
            </button>
          </div>
        )}
        {card.users.length === 0 ? (
          <p className={styles.empty}>{t('clients.card.noUsers')}</p>
        ) : (
          <TableBox label={t('clients.card.users')} cards>
            <thead>
              <tr>
                {(['login', 'name', 'role', 'actions'] as const).map((key) => (
                  <th key={key} scope="col">
                    {t(`clients.field.${key}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {card.users.map((u) => (
                <tr key={u.id}>
                  <th scope="row">{u.login}</th>
                  <td>{u.name || t('clients.field.notSet')}</td>
                  <td>{t(`clients.userRole.${u.role}`)}</td>
                  <td>
                    {u.role === 'admin' ? (
                      <button
                        type="button"
                        className={styles.button}
                        aria-label={`${t('clients.card.makeOwner')}: ${u.login}`}
                        onClick={() => show({ kind: 'owner', user: u })}
                      >
                        {t('clients.card.makeOwner')}
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </TableBox>
        )}
      </div>

      <div className={styles.panel}>
        <HistorySection key={revision} card={card} options={options} />
      </div>

      {isOwner ? (
        <div className={styles.panel}>
          <h3>{t('clients.delete.section')}</h3>
          <p className={styles.hint}>{t('clients.delete.hint')}</p>
          {openAccess ? (
            <p id="delete-blocked" className={styles.hint}>
              {t('clients.delete.openAccess')}
            </p>
          ) : null}
          <div className={styles.row}>
            <button
              type="button"
              className={styles.danger}
              disabled={openAccess}
              aria-describedby={openAccess ? 'delete-blocked' : undefined}
              onClick={() => show({ kind: 'delete' })}
            >
              {t('clients.delete.button')}
            </button>
          </div>
        </div>
      ) : null}

      {open?.kind === 'extend' ? (
        <ExtendDialog
          clientId={client.id}
          access={open.access}
          today={options.today}
          onDone={done}
          onClose={close}
        />
      ) : null}
      {open?.kind === 'status' ? (
        <StatusDialog
          clientId={client.id}
          clientName={client.name}
          access={open.access}
          onDone={done}
          onClose={close}
        />
      ) : null}
      {open?.kind === 'delete' ? <DeleteClientDialog client={client} onClose={close} /> : null}
      {open?.kind === 'partner' ? (
        <ClientPartnerDialog
          client={client}
          current={client.partnerId ?? null}
          partners={partners}
          onClose={close}
          onDone={() => done(t('partners.done.assigned'))}
        />
      ) : null}
      {open?.kind === 'impersonate' ? (
        <ImpersonateDialog client={client} onDone={done} onClose={close} />
      ) : null}
      {open?.kind === 'revokeInvite' ? (
        <RevokeOwnerInvitationDialog clientId={client.id} onDone={done} onClose={close} />
      ) : null}
      {open?.kind === 'inviteOwner' ? (
        <InviteOwnerDialog clientId={client.id} onDone={done} onClose={close} />
      ) : null}
      {open?.kind === 'limits' ? (
        <LimitsDialog client={client} onDone={done} onClose={close} />
      ) : null}
      {open?.kind === 'branch' ? (
        <BranchDialog clientId={client.id} branch={open.branch} onDone={done} onClose={close} />
      ) : null}
      {open?.kind === 'owner' ? (
        <OwnerDialog clientId={client.id} user={open.user} onDone={done} onClose={close} />
      ) : null}
    </>
  );
}

/** The board is one page for every clinic (a screen is bound by its code), at the root of the site. */
const boardAddress = (cabinet: string): string =>
  import.meta.env.VITE_BOARD_URL?.trim() || new URL('/', cabinet).href;

function Addresses({ addresses }: { addresses: ClientCard['addresses'] }) {
  const [message, setMessage] = useState('');
  if (!addresses.uuid) return <p className={styles.empty}>{t('clients.card.addressOff')}</p>;
  const rows = [
    [t('clients.card.addressUuid'), addresses.uuid],
    [t('clients.card.addressBoard'), boardAddress(addresses.uuid)],
  ] as [string, string][];

  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setMessage(t('clients.card.copied'));
    } catch {
      setMessage(t('clients.card.copyFailed'));
    }
  }

  return (
    <div className={styles.stack}>
      {rows.map(([label, value]) => (
        <div key={label} className={styles.row}>
          <span>{label}:</span>
          <code className={styles.code}>{value}</code>
          <button
            type="button"
            className={styles.button}
            aria-label={`${t('clients.card.copy')}: ${label}`}
            onClick={() => void copy(value)}
          >
            {t('clients.card.copy')}
          </button>
        </div>
      ))}
      <p role="status">{message}</p>
    </div>
  );
}

function Accesses({
  card,
  show,
  revision,
}: {
  card: ClientCard;
  show: (open: Open) => void;
  revision: number;
}) {
  const schedule = useSchedule(card.client.id, revision);
  if (card.accesses.length === 0) {
    return <p className={styles.empty}>{t('clients.access.none')}</p>;
  }
  const branchNames = (ids: string[]) =>
    ids.length === 0
      ? t('clients.access.allBranches')
      : ids.map((id) => card.branches.find((b) => b.id === id)?.name ?? id).join(', ');
  return (
    <TableBox label={t('clients.access.title')} cards>
      <thead>
        <tr>
          {(
            [
              'product',
              'status',
              'period',
              'limits',
              'options',
              'branches',
              'price',
              'note',
            ] as const
          ).map((key) => (
            <th key={key} scope="col">
              {t(`clients.access.${key}`)}
            </th>
          ))}
          <th scope="col">{t('clients.field.actions')}</th>
        </tr>
      </thead>
      <tbody>
        {card.accesses.map((a) => (
          <tr key={a.id} className={a.status === 'closed' ? styles.muted : undefined}>
            <th scope="row">
              {a.productName}
              <br />
              <span className={styles.hint}>{a.planName ?? t('clients.access.noPlan')}</span>
            </th>
            <td className={styles.statusCell}>
              <span className={styles.badge} data-status={a.status}>
                {t(`clients.status.${a.status}`)}
              </span>
              {a.kind === 'no_subscription' ? (
                <>
                  {' '}
                  <span className={styles.badge}>{t('clients.access.noSubscription')}</span>
                </>
              ) : null}
              <ScheduleNote item={schedule.get(a.id)} />
            </td>
            <td>
              {formatDay(a.startsOn)} —{' '}
              {a.endsOn ? formatDay(a.endsOn) : t('clients.access.endless')}
            </td>
            <td>
              <ul className={styles.plain}>
                {(['screens', 'branches', 'users'] as const).map((key) => (
                  <li key={key}>
                    {t(`clients.limit.${key}`)}: {a.limits[key]}
                  </li>
                ))}
              </ul>
            </td>
            <td>
              {a.options.map((o) => t(`clients.option.${o}`)).join(', ') ||
                t('clients.access.noOptions')}
            </td>
            <td>{branchNames(a.branchIds)}</td>
            <td>
              {formatMoney(a.priceKop)}
              {a.discountPct > 0 ? `, ${t('clients.access.discount')} ${a.discountPct}%` : ''}
            </td>
            <td className={styles.note}>{a.note || t('clients.field.notSet')}</td>
            <td>
              {a.status === 'closed' ? (
                <span className={styles.hint}>{t('clients.schedule.closedFinal')}</span>
              ) : (
                <div className={styles.actionsColumn}>
                  {a.kind === 'subscription' ? (
                    <button
                      type="button"
                      className={styles.primary}
                      onClick={() => show({ kind: 'extend', access: a })}
                    >
                      {t('clients.access.extend')}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className={styles.button}
                    onClick={() => show({ kind: 'status', access: a })}
                  >
                    {t('clients.access.changeStatus')}
                  </button>
                </div>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </TableBox>
  );
}

/** Loads quietly: the card works without it, so a failure only hides the notes. */
function useSchedule(clientId: string, revision: number): Map<string, AccessSchedule> {
  const [items, setItems] = useState<Map<string, AccessSchedule>>(new Map());
  useEffect(() => {
    const ctrl = new AbortController();
    accessSchedule(clientId, ctrl.signal).then(
      (r) => setItems(new Map(r.items.map((i) => [i.id, i]))),
      () => undefined,
    );
    return () => ctrl.abort();
  }, [clientId, revision]);
  return items;
}

function ScheduleNote({ item }: { item: AccessSchedule | undefined }) {
  if (!item || (!item.next && !item.last)) return null;
  return (
    <div className={styles.hint}>
      {item.next ? (
        <div>
          {t('clients.schedule.next')
            .replace('{status}', t(`clients.status.${item.next.to}`))
            .replace('{date}', formatDay(kyivDayOf(item.next.at)))}
        </div>
      ) : null}
      {item.last ? (
        <div>{t('clients.schedule.bySystem').replace('{when}', formatInstant(item.last.at))}</div>
      ) : null}
    </div>
  );
}

const kyivDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv' });
/** `YYYY-MM-DD` of an instant in Kyiv. */
const kyivDayOf = (iso: string): string => kyivDate.format(new Date(iso));
