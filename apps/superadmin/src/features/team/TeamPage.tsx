// СА-11: the platform team. The owner only (the server checks every call); each change asks for a
// reason, and the server asks for a fresh authenticator code. The one-time link is shown once.
import { useEffect, useId, useRef, useState } from 'react';
import {
  addMember,
  changeRole,
  listTeam,
  resetMember,
  setCabinetRight,
  setEnabled,
  type IssuedLink,
  type TeamRole,
  type TeamUser,
} from '../../api/team.js';
import { t, type MessageKey } from '../../i18n/uk.js';
import styles from '../clients/clients.module.css';
import own from './team.module.css';
import { formatInstant } from '../clients/format.js';
import { useLoad } from '../clients/hooks.js';
import { ActionDialog, Field, LoadState, TableBox } from '../clients/parts.js';

const ROLES: readonly TeamRole[] = ['owner', 'manager'];
const STATES: readonly TeamUser['state'][] = ['active', 'pending', 'link_expired', 'disabled'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** The badge colours of the client list, by the state of a person. */
const BADGE: Record<TeamUser['state'], string> = {
  active: 'active',
  pending: 'past_due',
  link_expired: 'closed',
  disabled: 'suspended',
};

type Action = 'role' | 'disable' | 'enable' | 'reset' | 'cabinet';

const roleName = (role: string): string =>
  role === 'owner' || role === 'manager' ? t(`roles.${role}`) : role;
const titled = (key: MessageKey, email: string) => t(key).replace('{email}', email);

export function TeamPage() {
  const list = useLoad('team', listTeam);
  const [search, setSearch] = useState('');
  const [role, setRole] = useState('');
  const [state, setState] = useState('');
  const [adding, setAdding] = useState(false);
  const [acting, setActing] = useState<{ action: Action; user: TeamUser } | null>(null);
  const [issued, setIssued] = useState<IssuedLink | null>(null);
  const [done, setDone] = useState('');
  const section = useRef<HTMLElement>(null);
  /** The person just changed and the list as it was then. */
  const changed = useRef<{ id: string; before: unknown } | null>(null);

  // The button that opened a dialog may be gone after the change: the focus goes to the first
  // button of the row, which every row has, and stays there through the reload.
  useEffect(() => {
    const target = changed.current;
    if (!target || adding || acting || issued) return;
    const root = section.current;
    (
      root?.querySelector<HTMLElement>(`[data-member="${target.id}"] button`) ??
      root?.querySelector<HTMLElement>('[data-add]')
    )?.focus();
    if (list.data !== target.before) changed.current = null;
  }, [list.data, adding, acting, issued]);

  if (!list.data) return <LoadState error={list.error} retry={list.reload} />;
  const { selfId, items } = list.data;
  const wanted = search.trim().toLowerCase();
  const shown = items.filter(
    (u) =>
      (!wanted || `${u.email} ${u.name}`.toLowerCase().includes(wanted)) &&
      (!role || u.role === role) &&
      (!state || u.state === state),
  );

  return (
    <section ref={section} className={styles.stack}>
      <div className={`${styles.filters} ${own.filters}`}>
        <Field label={t('team.search')}>
          {(a) => (
            <input
              {...a}
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          )}
        </Field>
        <Field label={t('team.filterRole')}>
          {(a) => (
            <select {...a} value={role} onChange={(e) => setRole(e.target.value)}>
              <option value="">{t('team.all')}</option>
              {ROLES.map((r) => (
                <option key={r} value={r}>
                  {roleName(r)}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label={t('team.filterState')}>
          {(a) => (
            <select {...a} value={state} onChange={(e) => setState(e.target.value)}>
              <option value="">{t('team.all')}</option>
              {STATES.map((s) => (
                <option key={s} value={s}>
                  {t(`team.states.${s}`)}
                </option>
              ))}
            </select>
          )}
        </Field>
        <button
          type="button"
          data-add
          className={styles.primary}
          onClick={() => {
            setDone('');
            setAdding(true);
          }}
        >
          {t('team.add')}
        </button>
      </div>

      <p role="status">{done}</p>

      {shown.length === 0 ? (
        <p className={styles.empty}>{t('team.empty')}</p>
      ) : (
        <TableBox label={t('team.caption')} cards>
          <thead>
            <tr>
              <th scope="col">{t('team.person')}</th>
              <th scope="col">{t('team.role')}</th>
              <th scope="col">{t('team.state')}</th>
              <th scope="col">{t('team.lastLogin')}</th>
              <th scope="col">{t('team.cabinet')}</th>
              <th scope="col">{t('team.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((user) => (
              <Row
                key={user.id}
                user={user}
                self={user.id === selfId}
                onAction={(action) => {
                  setDone('');
                  setActing({ action, user });
                }}
              />
            ))}
          </tbody>
        </TableBox>
      )}

      {adding ? (
        <AddDialog
          onClose={() => setAdding(false)}
          onIssued={(link) => {
            changed.current = { id: link.user.id, before: list.data };
            setIssued(link);
            list.reload();
          }}
        />
      ) : null}
      {acting ? (
        <ChangeDialog
          {...acting}
          onClose={() => setActing(null)}
          onIssued={setIssued}
          onChanged={() => {
            // The own role may have changed: the menu and the rights are read again.
            if (acting.user.id === selfId) return window.location.reload();
            const message =
              acting.action === 'disable'
                ? 'team.doneDisabled'
                : acting.action === 'enable'
                  ? 'team.doneEnabled'
                  : 'team.done';
            changed.current = { id: acting.user.id, before: list.data };
            setDone(titled(message, acting.user.email));
            list.reload();
          }}
        />
      ) : null}
      {/* After the form dialog has closed, so the focus lands in this one. */}
      {issued && !adding && !acting ? (
        <LinkDialog issued={issued} onClose={() => setIssued(null)} />
      ) : null}
    </section>
  );
}

function Row({
  user,
  self,
  onAction,
}: {
  user: TeamUser;
  self: boolean;
  onAction: (action: Action) => void;
}) {
  const waiting = user.state === 'pending' || user.state === 'link_expired';
  const action = (kind: Action, key: MessageKey) => (
    <button
      type="button"
      className={styles.button}
      aria-label={t('team.actionFor').replace('{action}', t(key)).replace('{email}', user.email)}
      onClick={() => onAction(kind)}
    >
      {t(key)}
    </button>
  );
  return (
    <tr data-member={user.id}>
      <th scope="row">
        <span className={own.email}>{user.email}</span>
        {self ? <span className={styles.hint}> ({t('team.self')})</span> : null}
        <div className={styles.hint}>{user.name}</div>
      </th>
      <td>{roleName(user.role)}</td>
      <td>
        {/* One box: in the narrow card layout the badge must not be stretched. */}
        <div>
          <span className={styles.badge} data-status={BADGE[user.state]}>
            {t(`team.states.${user.state}`)}
          </span>
          {user.linkExpiresAt ? (
            <div className={styles.hint}>
              {t('team.linkUntil').replace('{time}', formatInstant(user.linkExpiresAt))}
            </div>
          ) : null}
        </div>
      </td>
      <td>{user.lastLoginAt ? formatInstant(user.lastLoginAt) : t('team.never')}</td>
      <td>{user.canImpersonate ? t('team.yes') : t('team.no')}</td>
      <td>
        <div className={`${styles.actions} ${own.actions}`}>
          {action('role', 'team.changeRole')}
          {!self && user.state === 'active' ? action('disable', 'team.disable') : null}
          {!self && user.state === 'pending' ? action('disable', 'team.revokeLink') : null}
          {user.state === 'disabled' ? action('enable', 'team.enable') : null}
          {!self ? action('reset', waiting ? 'team.newLink' : 'team.reset') : null}
          {user.role === 'manager' && (user.canImpersonate || user.state === 'active')
            ? action('cabinet', user.canImpersonate ? 'team.denyCabinet' : 'team.allowCabinet')
            : null}
        </div>
      </td>
    </tr>
  );
}

function RoleSelect({
  value,
  roles = ROLES,
  onChange,
}: {
  value: TeamRole;
  roles?: readonly TeamRole[];
  onChange: (r: TeamRole) => void;
}) {
  return (
    <Field label={t('team.role')}>
      {(a) => (
        <select {...a} value={value} onChange={(e) => onChange(e.target.value as TeamRole)}>
          {roles.map((r) => (
            <option key={r} value={r}>
              {roleName(r)}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
}

function AddDialog({
  onClose,
  onIssued,
}: {
  onClose: () => void;
  onIssued: (link: IssuedLink) => void;
}) {
  const hintId = useId();
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState<TeamRole>('manager');
  const [checked, setChecked] = useState(false);
  const emailError = checked && !EMAIL_RE.test(email.trim()) ? t('team.errorEmail') : undefined;
  const nameError = checked && !name.trim() ? t('team.errorName') : undefined;

  return (
    <ActionDialog
      title={t('team.addTitle')}
      submitLabel={t('team.addSubmit')}
      describedBy={hintId}
      onClose={onClose}
      onSubmit={(reason) => {
        setChecked(true);
        if (!EMAIL_RE.test(email.trim()) || !name.trim()) return false;
        return addMember({ email: email.trim(), name: name.trim(), role, reason }).then(onIssued);
      }}
    >
      <p id={hintId}>{t('team.addHint')}</p>
      <Field label={t('team.email')} error={emailError}>
        {(a) => (
          <input
            {...a}
            type="email"
            autoComplete="off"
            maxLength={254}
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        )}
      </Field>
      <Field label={t('team.name')} error={nameError}>
        {(a) => (
          <input
            {...a}
            autoComplete="off"
            maxLength={100}
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        )}
      </Field>
      <RoleSelect value={role} onChange={setRole} />
    </ActionDialog>
  );
}

function ChangeDialog({
  action,
  user,
  onClose,
  onChanged,
  onIssued,
}: {
  action: Action;
  user: TeamUser;
  onClose: () => void;
  onChanged: () => void;
  onIssued: (link: IssuedLink) => void;
}) {
  const hintId = useId();
  const offered = ROLES.filter((r) => r !== user.role);
  const [role, setRole] = useState<TeamRole>(offered.includes('manager') ? 'manager' : offered[0]!);
  const allow = !user.canImpersonate;
  const waiting = user.state === 'pending' || user.state === 'link_expired';
  const texts: Record<Action, { title: MessageKey; hint: MessageKey | null; submit: MessageKey }> =
    {
      role: { title: 'team.roleTitle', hint: 'team.roleHint', submit: 'team.changeRole' },
      disable:
        user.state === 'pending'
          ? { title: 'team.revokeTitle', hint: 'team.revokeHint', submit: 'team.revokeLink' }
          : { title: 'team.disableTitle', hint: 'team.disableHint', submit: 'team.disable' },
      enable: { title: 'team.enableTitle', hint: 'team.enableHint', submit: 'team.enable' },
      reset: waiting
        ? { title: 'team.newLinkTitle', hint: 'team.newLinkHint', submit: 'team.newLink' }
        : { title: 'team.resetTitle', hint: 'team.resetHint', submit: 'team.reset' },
      cabinet: {
        title: 'team.cabinetTitle',
        hint: null,
        submit: allow ? 'team.allowCabinet' : 'team.denyCabinet',
      },
    };
  const { title, hint, submit } = texts[action];
  const send: Record<Action, (reason: string) => Promise<unknown>> = {
    role: (reason) =>
      changeRole(user.id, role, reason).then((link) => {
        if (link) onIssued(link);
      }),
    disable: (reason) => setEnabled(user.id, false, reason),
    enable: (reason) => setEnabled(user.id, true, reason),
    reset: (reason) => resetMember(user.id, reason).then(onIssued),
    cabinet: (reason) => setCabinetRight(user.id, allow, reason),
  };

  return (
    <ActionDialog
      title={titled(title, user.email)}
      submitLabel={t(submit)}
      danger={action === 'disable' || action === 'reset'}
      {...(hint ? { describedBy: hintId } : {})}
      onClose={onClose}
      onSubmit={(reason) => send[action](reason).then(onChanged)}
    >
      {hint ? <p id={hintId}>{t(hint)}</p> : null}
      {action === 'reset' && user.state === 'disabled' ? (
        <p className={styles.note}>{t('team.resetDisabledHint')}</p>
      ) : null}
      {action === 'role' ? <RoleSelect value={role} roles={offered} onChange={setRole} /> : null}
    </ActionDialog>
  );
}

/** The link, when the letter did not take it, exists only here: closing the dialog forgets it. */
export function LinkDialog({
  issued,
  onClose,
}: {
  issued: Pick<IssuedLink, 'link' | 'expiresAt' | 'delivery'> & { user: { email: string } };
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const opener = useRef(document.activeElement);
  const titleId = useId();
  const textId = useId();
  const [copied, setCopied] = useState('');

  useEffect(() => {
    const dialog = ref.current!;
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    (field.current ?? close.current)?.focus();
    field.current?.select();
    const previous = opener.current;
    return () => {
      if (typeof dialog.close === 'function') dialog.close();
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, []);

  const until = formatInstant(issued.expiresAt);

  async function copy() {
    try {
      await navigator.clipboard.writeText(issued.link ?? '');
      setCopied(t('team.copied'));
    } catch {
      field.current?.select();
      setCopied(t('team.copyFailed'));
    }
  }

  return (
    <dialog
      ref={ref}
      className={styles.dialog}
      aria-labelledby={titleId}
      aria-describedby={textId}
      // Esc would throw the link away by accident: only the button closes.
      onCancel={(e) => e.preventDefault()}
    >
      <div className={styles.stack}>
        <h3 id={titleId}>{titled('team.linkTitle', issued.user.email)}</h3>
        <p id={textId}>
          {issued.link ? (
            <>
              {t('team.linkOnce').replace('{time}', until)}{' '}
              {issued.delivery === 'sent' ? null : t(`team.delivery.${issued.delivery}`)}
            </>
          ) : (
            t('team.linkSent').replace('{email}', issued.user.email).replace('{time}', until)
          )}
        </p>
        {issued.link ? (
          <div className={styles.field}>
            <label htmlFor={`${titleId}-link`}>{t('team.linkLabel')}</label>
            <textarea
              id={`${titleId}-link`}
              ref={field}
              className={styles.code}
              rows={3}
              readOnly
              value={issued.link}
              onFocus={(e) => e.target.select()}
            />
          </div>
        ) : null}
        <p role="status">{copied}</p>
        <div className={styles.row}>
          {issued.link ? (
            <button type="button" className={styles.primary} onClick={() => void copy()}>
              {t('team.copy')}
            </button>
          ) : null}
          <button type="button" ref={close} className={styles.button} onClick={onClose}>
            {t('team.close')}
          </button>
        </div>
      </div>
    </dialog>
  );
}
