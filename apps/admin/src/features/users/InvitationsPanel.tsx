import {
  emailSchema,
  type AssignableRole,
  type InvitationIssued,
  type InvitationView,
} from '@medtablo/shared';
import { useId, useState } from 'react';
import { listBranches } from '../../api/branches.js';
import { createInvitation, listInvitations, revokeInvitation } from '../../api/invitations.js';
import { ApiError } from '../../api/errors.js';
import { useImpersonation } from '../../app/AuthProvider.js';
import { useAnnouncer } from '../../app/hooks/useAnnouncer.js';
import { useAsync } from '../../app/hooks/useAsync.js';
import { t, tf, type MessageKey } from '../../i18n/uk.js';
import { ConfirmDialog } from '../../ui/ConfirmDialog.js';
import { FormDialog } from '../../ui/FormDialog.js';
import schedule from '../schedule/Schedule.module.css';
import { BranchField, branchSummary, canBeLimited, type BranchList } from './BranchPicker.js';
import { Field } from './Field.js';
import { messageOf } from './password.js';
import { RoleSelect } from './RoleSelect.js';
import styles from './Users.module.css';

const STATUS: Record<InvitationView['status'], MessageKey> = {
  active: 'invitations.statusActive',
  used: 'invitations.statusUsed',
  revoked: 'invitations.statusRevoked',
  expired: 'invitations.statusExpired',
};

const dateOf = (iso: string): string =>
  new Intl.DateTimeFormat('uk-UA', {
    timeZone: 'Europe/Kyiv',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(iso));

function errorText(err: unknown): string {
  if (err instanceof ApiError && err.code === 'invitation_exists') return t('invitations.exists');
  if (err instanceof ApiError && err.code === 'email_member') return t('invitations.member');
  return messageOf(err);
}

function InviteDialog({
  branches,
  onClose,
  onIssued,
}: {
  branches: BranchList;
  onClose: () => void;
  onIssued: (issued: InvitationIssued) => void;
}) {
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<AssignableRole>('editor');
  const [branchIds, setBranchIds] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const roleId = useId();

  async function submit() {
    if (!emailSchema.safeParse(email).success) {
      setError(t('invitations.emailRule'));
      return;
    }
    setError(null);
    setBusy(true);
    try {
      onIssued(
        await createInvitation({
          email,
          role,
          ...(canBeLimited(role) && branchIds.length > 0 ? { branchIds } : {}),
        }),
      );
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  return (
    <FormDialog
      title={t('invitations.newTitle')}
      submitLabel={t('invitations.send')}
      error={error}
      busy={busy}
      onSubmit={() => void submit()}
      onCancel={onClose}
    >
      <Field
        label={t('invitations.email')}
        type="email"
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        maxLength={254}
        value={email}
        onValue={setEmail}
      />
      <div className={styles.field}>
        <label htmlFor={roleId}>{t('invitations.role')}</label>
        <RoleSelect id={roleId} value={role} onValue={setRole} />
      </div>
      {canBeLimited(role) ? (
        <BranchField list={branches} value={branchIds} onValue={setBranchIds} />
      ) : null}
    </FormDialog>
  );
}

type Notice = { kind: 'ok' | 'warn'; text: string; devLink?: string };

/** Invitations of the clinic (administrators only; the server enforces it). */
export function InvitationsPanel() {
  const state = useAsync((signal) => listInvitations(signal), []);
  const branchList = useAsync((signal) => listBranches(signal), []);
  const support = useImpersonation() !== null;
  const hintId = useId();
  const locked = support ? { 'aria-disabled': true, 'aria-describedby': hintId } : {};
  const lockedClass = support ? ` ${styles.locked}` : '';
  const { message, announce } = useAnnouncer();
  const [dialog, setDialog] = useState<'new' | InvitationView | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const close = () => {
    setDialog(null);
    setError(null);
  };

  async function revoke(row: InvitationView) {
    setBusy(true);
    setError(null);
    try {
      await revokeInvitation(row.id);
      announce(tf('invitations.revoked', { email: row.email }));
      await state.reload();
      close();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  const issued = (res: InvitationIssued) => {
    setNotice(
      res.delivery === 'sent'
        ? {
            kind: 'ok',
            text: tf('invitations.sent', { email: res.invitation.email }),
            ...(res.devLink ? { devLink: res.devLink } : {}),
          }
        : { kind: 'warn', text: t('invitations.notSent') },
    );
    announce(
      res.delivery === 'sent'
        ? tf('invitations.sent', { email: res.invitation.email })
        : t('invitations.notSent'),
    );
    void state.reload();
    close();
  };

  return (
    <section className={schedule.panel} aria-labelledby="invitations-title">
      <h2 id="invitations-title">{t('invitations.title')}</h2>
      <p className={schedule.muted}>{t('invitations.intro')}</p>
      <div className={schedule.toolbar}>
        <button
          type="button"
          className={`${schedule.primary}${lockedClass}`}
          {...locked}
          onClick={() => {
            if (!support) setDialog('new');
          }}
        >
          {t('invitations.add')}
        </button>
      </div>
      {support ? (
        <p id={hintId} className={schedule.muted}>
          {t('invitations.locked')}
        </p>
      ) : null}
      <p role="status" className="sr-only">
        {message}
      </p>
      {notice ? (
        <div
          role={notice.kind === 'warn' ? 'alert' : undefined}
          className={notice.kind === 'warn' ? schedule.alert : schedule.status}
        >
          <p>{notice.text}</p>
          {notice.devLink ? (
            <p>
              {t('invitations.devLink')} <code>{notice.devLink}</code>
            </p>
          ) : null}
        </div>
      ) : null}
      {state.error ? (
        <div role="alert" className={schedule.alert}>
          <p>
            {t('invitations.loadError')}: {state.error}
          </p>
          <button type="button" className={schedule.btn} onClick={() => void state.reload()}>
            {t('invitations.retry')}
          </button>
        </div>
      ) : null}
      {!state.data && !state.error ? (
        <p role="status" className={schedule.muted}>
          {t('invitations.loading')}
        </p>
      ) : null}
      {state.data && state.data.length === 0 ? (
        <p className={schedule.muted}>{t('invitations.empty')}</p>
      ) : null}
      {state.data && state.data.length > 0 ? (
        <table className={styles.table}>
          <caption className="sr-only">{t('invitations.caption')}</caption>
          <thead>
            <tr>
              <th scope="col">{t('invitations.email')}</th>
              <th scope="col">{t('invitations.role')}</th>
              <th scope="col">{t('invitations.status')}</th>
              <th scope="col">{t('invitations.expires')}</th>
              <th scope="col">{t('invitations.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {state.data.map((row) => (
              <tr key={row.id}>
                <th scope="row">{row.email}</th>
                <td data-label={t('invitations.role')}>
                  {t(`roles.${row.role}`)}
                  {branchList.data && (row.branchIds?.length ?? 0) > 0 ? (
                    <span className={styles.scope}>
                      {t('users.branchesLegend')}:{' '}
                      {branchSummary(row.branchIds ?? [], branchList.data)}
                    </span>
                  ) : null}
                </td>
                <td data-label={t('invitations.status')}>{t(STATUS[row.status])}</td>
                <td data-label={t('invitations.expires')}>{dateOf(row.expiresAt)}</td>
                <td>
                  {row.status === 'active' && row.role !== 'owner' ? (
                    <button
                      type="button"
                      className={`${schedule.btn} ${schedule.danger}${lockedClass}`}
                      aria-label={`${t('invitations.revoke')}: ${row.email}`}
                      {...locked}
                      onClick={() => {
                        if (!support) setDialog(row);
                      }}
                    >
                      {t('invitations.revoke')}
                    </button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {dialog === 'new' ? (
        <InviteDialog
          branches={{
            items: branchList.data,
            error: branchList.error,
            reload: branchList.reload,
          }}
          onClose={close}
          onIssued={issued}
        />
      ) : null}
      {dialog && dialog !== 'new' ? (
        <ConfirmDialog
          title={tf('invitations.revokeTitle', { email: dialog.email })}
          text={t('invitations.revokeText')}
          confirmLabel={t('invitations.revoke')}
          error={error}
          busy={busy}
          onConfirm={() => void revoke(dialog)}
          onCancel={close}
        />
      ) : null}
    </section>
  );
}
