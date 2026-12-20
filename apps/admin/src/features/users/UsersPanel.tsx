import type { AssignableRole, UserView } from '@medtablo/shared';
import { useEffect, useId, useRef, useState } from 'react';
import { listBranches } from '../../api/branches.js';
import { changeUserRole, deleteUser, listUsers, transferOwnership } from '../../api/users.js';
import { useAnnouncer } from '../../app/hooks/useAnnouncer.js';
import { useImpersonation } from '../../app/AuthProvider.js';
import { useAsync } from '../../app/hooks/useAsync.js';
import { t, tf } from '../../i18n/uk.js';
import { ConfirmDialog } from '../../ui/ConfirmDialog.js';
import schedule from '../schedule/Schedule.module.css';
import { messageOf } from './password.js';
import { RoleSelect } from './RoleSelect.js';
import { BranchLoadError, branchSummary, canBeLimited } from './BranchPicker.js';
import { BranchesDialog, EmailDialog, NewUserDialog, SetPasswordDialog } from './UserDialogs.js';
import styles from './Users.module.css';

type Action =
  | { kind: 'new' }
  | { kind: 'password'; user: UserView }
  | { kind: 'email'; user: UserView }
  | { kind: 'branches'; user: UserView }
  | { kind: 'role'; user: UserView; role: AssignableRole }
  | { kind: 'delete'; user: UserView }
  | { kind: 'transfer'; user: UserView };

/** Accounts of the organization (administrators only; the server enforces it). */
export function UsersPanel({
  selfId,
  onTransferred,
}: {
  selfId: string;
  /** The signed-in owner gave the clinic away: the own role has changed. */
  onTransferred?: () => void;
}) {
  const state = useAsync((signal) => listUsers(signal), []);
  // Until the list is loaded nothing is said about the branches of an account.
  const branchList = useAsync((signal) => listBranches(signal), []);
  const branches = branchList.data;
  const limitable = (user: UserView) =>
    canBeLimited(user.role) &&
    branches !== undefined &&
    (branches.length > 1 || (user.branchIds?.length ?? 0) > 0);
  const listProps = {
    items: branches,
    error: branchList.error,
    reload: branchList.reload,
  };
  const support = useImpersonation() !== null;
  // Every change of users is refused by the server in a support session; say so before the click.
  // The buttons stay focusable (aria-disabled) and point at the visible explanation.
  const hintId = useId();
  const locked = support ? { 'aria-disabled': true, 'aria-describedby': hintId } : {};
  const lockedClass = support ? ` ${styles.locked}` : '';
  const change = (next: Action) => () => {
    if (!support) setAction(next);
  };
  const { message, announce } = useAnnouncer();
  const [action, setAction] = useState<Action | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const addRef = useRef<HTMLButtonElement>(null);
  const focusAdd = useRef(false);

  // The deleted row (with the button that opened the dialog) is gone: keep the focus on the page.
  useEffect(() => {
    if (!focusAdd.current || action) return;
    focusAdd.current = false;
    addRef.current?.focus();
  });

  const close = () => {
    setAction(null);
    setError(null);
  };
  const replace = (user: UserView) =>
    state.setData((list) =>
      [...(list ?? []).filter((u) => u.id !== user.id), user].sort((a, b) =>
        a.login.localeCompare(b.login),
      ),
    );

  async function confirm() {
    if (
      !action ||
      action.kind === 'new' ||
      action.kind === 'password' ||
      action.kind === 'email' ||
      action.kind === 'branches'
    ) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (action.kind === 'role') {
        replace(await changeUserRole(action.user.id, action.role));
        announce(tf('users.roleChanged', { login: action.user.login }));
      } else if (action.kind === 'transfer') {
        await transferOwnership(action.user.id);
        announce(tf('users.transferred', { login: action.user.login }));
        await state.reload();
        onTransferred?.();
      } else {
        await deleteUser(action.user.id);
        focusAdd.current = true;
        state.setData((list) => list?.filter((u) => u.id !== action.user.id));
        announce(tf('users.deleted', { login: action.user.login }));
      }
      close();
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  const isOwner = state.data?.some((u) => u.id === selfId && u.role === 'owner') ?? false;

  return (
    <div className={schedule.panel}>
      <p className={schedule.muted}>{t('users.intro')}</p>
      <div className={schedule.toolbar}>
        <button
          type="button"
          ref={addRef}
          className={`${schedule.primary}${lockedClass}`}
          {...locked}
          onClick={change({ kind: 'new' })}
        >
          {t('users.add')}
        </button>
      </div>
      {support ? (
        <p id={hintId} className={schedule.muted}>
          {t('impersonation.usersLocked')}
        </p>
      ) : null}
      <p role="status" className={message ? schedule.status : 'sr-only'}>
        {message}
      </p>
      {branchList.error && !branches ? <BranchLoadError list={listProps} /> : null}
      {state.error ? (
        <div role="alert" className={schedule.alert}>
          <p>
            {t('users.loadError')}: {state.error}
          </p>
          <button type="button" className={schedule.btn} onClick={() => void state.reload()}>
            {t('users.retry')}
          </button>
        </div>
      ) : null}
      {!state.data && !state.error ? (
        <p role="status" className={schedule.muted}>
          {t('users.loading')}
        </p>
      ) : null}
      {state.data ? (
        <table className={styles.table}>
          <caption className="sr-only">{t('tabs.users')}</caption>
          <thead>
            <tr>
              <th scope="col">{t('users.login')}</th>
              <th scope="col">{t('users.name')}</th>
              <th scope="col">{t('users.email')}</th>
              <th scope="col">{t('users.role')}</th>
              <th scope="col">{t('users.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {state.data.map((user) => {
              const self = user.id === selfId;
              return (
                <tr key={user.id}>
                  <th scope="row">
                    {user.login}
                    {self ? <span className={styles.badge}>{t('users.you')}</span> : null}
                    {user.locked ? <span className={styles.badge}>{t('users.locked')}</span> : null}
                  </th>
                  <td data-label={t('users.name')}>{user.name || t('common.dash')}</td>
                  <td data-label={t('users.email')}>
                    {user.email ?? t('common.dash')}
                    {user.email && user.emailVerified === false ? (
                      <span className={styles.badge}>{t('users.emailUnverified')}</span>
                    ) : null}
                  </td>
                  <td data-label={t('users.role')}>
                    {self || user.role === 'owner' ? (
                      t(`roles.${user.role}`)
                    ) : (
                      <RoleSelect
                        aria-label={`${t('users.role')}: ${user.login}`}
                        value={user.role}
                        disabled={support}
                        aria-describedby={support ? hintId : undefined}
                        onValue={(role) => setAction({ kind: 'role', user, role })}
                      />
                    )}
                    {branches && limitable(user) ? (
                      <span className={styles.scope}>
                        {t('users.branchesLegend')}: {branchSummary(user.branchIds ?? [], branches)}
                      </span>
                    ) : null}
                  </td>
                  <td>
                    <div className={styles.actions}>
                      {self ? (
                        <>
                          <span className={schedule.muted}>{t('users.selfNote')}</span>
                          <button
                            type="button"
                            className={`${schedule.btn}${lockedClass}`}
                            aria-label={`${t('users.email')}: ${user.login}`}
                            {...locked}
                            onClick={change({ kind: 'email', user })}
                          >
                            {t('users.email')}
                          </button>
                        </>
                      ) : user.role === 'owner' ? (
                        <span className={schedule.muted}>{t('users.ownerNote')}</span>
                      ) : (
                        <>
                          {isOwner && user.role === 'admin' ? (
                            <button
                              type="button"
                              className={`${schedule.btn}${lockedClass}`}
                              aria-label={`${t('users.transfer')}: ${user.login}`}
                              {...locked}
                              onClick={change({ kind: 'transfer', user })}
                            >
                              {t('users.transfer')}
                            </button>
                          ) : null}
                          {isOwner ? (
                            <button
                              type="button"
                              className={`${schedule.btn}${lockedClass}`}
                              aria-label={`${t('users.email')}: ${user.login}`}
                              {...locked}
                              onClick={change({ kind: 'email', user })}
                            >
                              {t('users.email')}
                            </button>
                          ) : null}
                          {limitable(user) ? (
                            <button
                              type="button"
                              className={`${schedule.btn}${lockedClass}`}
                              aria-label={`${t('users.branches')}: ${user.login}`}
                              {...locked}
                              onClick={change({ kind: 'branches', user })}
                            >
                              {t('users.branches')}
                            </button>
                          ) : null}
                          <button
                            type="button"
                            className={`${schedule.btn}${lockedClass}`}
                            aria-label={`${t('users.setPassword')}: ${user.login}`}
                            {...locked}
                            onClick={change({ kind: 'password', user })}
                          >
                            {t('users.setPassword')}
                          </button>
                          <button
                            type="button"
                            className={`${schedule.btn} ${schedule.danger}${lockedClass}`}
                            aria-label={`${t('users.delete')}: ${user.login}`}
                            {...locked}
                            onClick={change({ kind: 'delete', user })}
                          >
                            {t('users.delete')}
                          </button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : null}
      {action?.kind === 'new' ? (
        <NewUserDialog
          branches={listProps}
          onClose={close}
          onCreated={(user) => {
            replace(user);
            announce(tf('users.created', { login: user.login }));
            close();
          }}
        />
      ) : null}
      {action?.kind === 'branches' && branches ? (
        <BranchesDialog
          user={action.user}
          branches={branches}
          onClose={close}
          onDone={(user) => {
            replace(user);
            announce(tf('users.branchesSaved', { login: user.login }));
            close();
          }}
        />
      ) : null}
      {action?.kind === 'password' ? (
        <SetPasswordDialog
          user={action.user}
          onClose={close}
          onDone={() => {
            announce(tf('users.passwordSet', { login: action.user.login }));
            close();
          }}
        />
      ) : null}
      {action?.kind === 'email' ? (
        <EmailDialog
          user={action.user}
          self={action.user.id === selfId}
          onClose={close}
          onDone={(user, cleared) => {
            replace(user);
            announce(
              tf(cleared ? 'users.emailCleared' : 'users.emailSaved', { login: user.login }),
            );
            close();
          }}
        />
      ) : null}
      {action?.kind === 'role' ? (
        <ConfirmDialog
          title={t('users.roleTitle')}
          text={`${action.user.login}: ${t(`roles.${action.user.role}`)} → ${t(`roles.${action.role}`)}. ${t('users.roleText')}`}
          confirmLabel={t('users.roleYes')}
          error={error}
          busy={busy}
          onConfirm={() => void confirm()}
          onCancel={close}
        />
      ) : null}
      {action?.kind === 'transfer' ? (
        <ConfirmDialog
          title={tf('users.transferTitle', { login: action.user.login })}
          text={t('users.transferText')}
          confirmLabel={t('users.transfer')}
          error={error}
          busy={busy}
          onConfirm={() => void confirm()}
          onCancel={close}
        />
      ) : null}
      {action?.kind === 'delete' ? (
        <ConfirmDialog
          title={tf('users.deleteTitle', { login: action.user.login })}
          text={t('users.deleteText')}
          confirmLabel={t('users.delete')}
          error={error}
          busy={busy}
          onConfirm={() => void confirm()}
          onCancel={close}
        />
      ) : null}
    </div>
  );
}
