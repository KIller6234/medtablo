// The changes made from the client card. Each asks for a reason (ДП-11).
import { useId, useState } from 'react';
import {
  appointOwner,
  changeStatus,
  closeAccess,
  createBranch,
  deleteClient,
  extendAccess,
  impersonate,
  inviteOwner,
  revokeOwnerInvitation,
  setLimits,
  STATUSES,
  updateBranch,
  type Access,
  type Branch,
  type ClientCard,
  type Status,
} from '../../api/clients.js';
import { ApiError } from '../../api/errors.js';
import { isStepUpFresh } from '../../api/stepUp.js';
import { useIsOwner } from '../../app/AuthProvider.js';
import { t } from '../../i18n/uk.js';
import styles from './clients.module.css';
import { setFlash } from './flash.js';
import { formatDay, parseCount, SLUG_RE } from './format.js';
import { ActionDialog, Field } from './parts.js';

interface DialogProps {
  onDone: (message?: string) => void;
  onClose: () => void;
}

const PERIODS = [1, 3, 6, 12] as const;
type Period = (typeof PERIODS)[number] | 'custom';

export function ExtendDialog({
  clientId,
  access,
  today,
  onDone,
  onClose,
}: DialogProps & { clientId: string; access: Access; today: string }) {
  const [period, setPeriod] = useState<Period>(1);
  const [until, setUntil] = useState('');
  const [noDate, setNoDate] = useState(false);
  const base = access.endsOn && access.endsOn >= today ? access.endsOn : today;

  return (
    <ActionDialog
      title={t('clients.extend.title')}
      submitLabel={t('clients.extend.submit')}
      reasonLabel={t('clients.field.comment')}
      missingReason={t('clients.error.comment')}
      onClose={onClose}
      onSubmit={(reason) => {
        const missing = period === 'custom' && !(until > base);
        setNoDate(missing);
        if (missing) return false;
        return extendAccess(clientId, access.id, {
          ...(period === 'custom' ? { until } : { months: period }),
          currentEndsAt: access.endsAt!,
          reason,
        }).then(({ endsOn }) => onDone(`${t('clients.extend.done')} ${formatDay(endsOn)}`));
      }}
    >
      <p>
        {access.productName}. {t('clients.extend.from')} {formatDay(base)}.
      </p>
      <fieldset>
        <legend>{t('clients.extend.period')}</legend>
        {[...PERIODS, 'custom' as const].map((p) => (
          <label key={p} className={styles.check}>
            <input
              type="radio"
              name="period"
              checked={period === p}
              onChange={() => setPeriod(p)}
            />
            {t(p === 'custom' ? 'clients.extend.custom' : `clients.extend.m${p}`)}
          </label>
        ))}
      </fieldset>
      {period === 'custom' ? (
        <Field
          label={t('clients.extend.date')}
          error={noDate ? t('clients.error.date') : undefined}
        >
          {(a) => (
            <input
              {...a}
              type="date"
              min={base}
              value={until}
              onChange={(e) => setUntil(e.target.value)}
            />
          )}
        </Field>
      ) : null}
    </ActionDialog>
  );
}

export function StatusDialog({
  clientId,
  clientName,
  access,
  onDone,
  onClose,
}: DialogProps & { clientId: string; clientName: string; access: Access }) {
  const [status, setStatus] = useState<Status | ''>('');
  const [missing, setMissing] = useState(false);
  const [typed, setTyped] = useState('');
  const [wrongName, setWrongName] = useState(false);
  // Closing is the platform owner's alone; the server checks it again (ADR 0038).
  const mayClose = useIsOwner();
  const allowed = STATUSES.filter(
    (s) =>
      s !== access.status &&
      (s !== 'closed' || mayClose) &&
      !(access.kind === 'no_subscription' && (s === 'trial' || s === 'past_due')),
  );

  return (
    <ActionDialog
      title={t('clients.statusChange.title')}
      submitLabel={t('clients.statusChange.submit')}
      onClose={onClose}
      onSubmit={(reason) => {
        setMissing(!status);
        if (!status) return false;
        if (status === 'closed') {
          const same = typed.normalize('NFC').trim() === clientName.normalize('NFC').trim();
          setWrongName(!same);
          if (!same) return false;
          return closeAccess(clientId, access.id, typed, reason)
            .catch((e: unknown) => {
              if (e instanceof ApiError && e.code === 'confirm_name_mismatch') {
                throw new ApiError(e.status, e.code, t('clients.statusChange.confirmNameServer'));
              }
              throw e;
            })
            .then(() => onDone());
        }
        return changeStatus(clientId, access.id, status, reason).then(() => onDone());
      }}
    >
      <p>
        {access.productName}: {t(`clients.status.${access.status}`)}
      </p>
      {access.endsAt && Date.parse(access.endsAt) < Date.now() ? (
        <p className={styles.hint}>{t('clients.statusChange.expiredHint')}</p>
      ) : null}
      <Field
        label={t('clients.statusChange.next')}
        error={missing ? t('clients.error.required') : undefined}
      >
        {(a) => (
          <select {...a} value={status} onChange={(e) => setStatus(e.target.value as Status | '')}>
            <option value="">{t('clients.statusChange.choose')}</option>
            {allowed.map((s) => (
              <option key={s} value={s}>
                {t(`clients.status.${s}`)}
              </option>
            ))}
          </select>
        )}
      </Field>
      {status === 'closed' ? (
        <>
          <p className={styles.error}>{t('clients.statusChange.closedWarning')}</p>
          <p className={styles.error}>{t('clients.statusChange.closedAlarm')}</p>
          <p>
            <strong>{clientName}</strong>
          </p>
          <Field
            label={t('clients.statusChange.confirmName')}
            error={wrongName ? t('clients.statusChange.confirmNameWrong') : undefined}
          >
            {(a) => (
              <input
                {...a}
                autoComplete="off"
                spellCheck={false}
                maxLength={200}
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
              />
            )}
          </Field>
        </>
      ) : null}
    </ActionDialog>
  );
}

const CAPS = ['maxBranches', 'maxScreens', 'maxUsers'] as const;

export function LimitsDialog({
  client,
  onDone,
  onClose,
}: DialogProps & { client: ClientCard['client'] }) {
  const [values, setValues] = useState({
    maxBranches: client.maxBranches?.toString() ?? '',
    maxScreens: client.maxScreens?.toString() ?? '',
    maxUsers: client.maxUsers?.toString() ?? '',
    slug: client.slug ?? '',
  });
  const [bad, setBad] = useState<string[]>([]);
  const bind = (key: keyof typeof values) => ({
    value: values[key],
    onChange: (e: { target: { value: string } }) =>
      setValues((v) => ({ ...v, [key]: e.target.value })),
  });
  const cap = (text: string) => (text.trim() ? parseCount(text) : null);

  return (
    <ActionDialog
      title={t('clients.card.limits')}
      onClose={onClose}
      onSubmit={(reason) => {
        const slug = values.slug.trim();
        const wrong: string[] = CAPS.filter((k) => values[k].trim() && cap(values[k]) === null);
        if (slug && !SLUG_RE.test(slug)) wrong.push('slug');
        setBad(wrong);
        if (wrong.length > 0) return false;
        return setLimits(client.id, {
          maxBranches: cap(values.maxBranches),
          maxScreens: cap(values.maxScreens),
          maxUsers: cap(values.maxUsers),
          slug: slug || null,
          reason,
        }).then(() => onDone());
      }}
    >
      <p className={styles.hint}>{t('clients.card.emptyUnlimited')}</p>
      {CAPS.map((key) => (
        <Field
          key={key}
          label={t(`clients.card.${key}`)}
          error={bad.includes(key) ? t('clients.error.number') : undefined}
        >
          {(a) => <input {...a} {...bind(key)} inputMode="numeric" maxLength={6} />}
        </Field>
      ))}
      <Field
        label={t('clients.card.slug')}
        hint={t('clients.card.slugHint')}
        error={bad.includes('slug') ? t('clients.card.slugHint') : undefined}
      >
        {(a) => <input {...a} {...bind('slug')} maxLength={63} spellCheck={false} />}
      </Field>
    </ActionDialog>
  );
}

export function BranchDialog({
  clientId,
  branch,
  onDone,
  onClose,
}: DialogProps & { clientId: string; branch: Branch | null }) {
  const [name, setName] = useState(branch?.name ?? '');
  const [address, setAddress] = useState(branch?.address ?? '');
  const [noName, setNoName] = useState(false);

  return (
    <ActionDialog
      title={branch ? t('clients.card.editBranch') : t('clients.card.addBranch')}
      onClose={onClose}
      onSubmit={(reason) => {
        setNoName(!name.trim());
        if (!name.trim()) return false;
        const body = { name: name.trim(), address: address.trim(), reason };
        const sending = branch
          ? updateBranch(clientId, branch.id, body)
          : createBranch(clientId, body);
        return sending.then(() => onDone());
      }}
    >
      <Field
        label={t('clients.card.branchName')}
        error={noName ? t('clients.error.required') : undefined}
      >
        {(a) => (
          <input {...a} maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
        )}
      </Field>
      <Field label={t('clients.card.branchAddress')}>
        {(a) => (
          <input
            {...a}
            maxLength={300}
            value={address}
            onChange={(e) => setAddress(e.target.value)}
          />
        )}
      </Field>
    </ActionDialog>
  );
}

export function OwnerDialog({
  clientId,
  user,
  onDone,
  onClose,
}: DialogProps & { clientId: string; user: ClientCard['users'][number] }) {
  return (
    <ActionDialog
      title={`${t('clients.card.makeOwner')}: ${user.login}`}
      onClose={onClose}
      onSubmit={(reason) => appointOwner(clientId, user.id, reason).then(() => onDone())}
    >
      <p>{t('clients.card.ownerWarning')}</p>
    </ActionDialog>
  );
}

/**
 * Signs in to the clinic's cabinet as its owner. The blank tab is opened synchronously on the click
 * (after an `await` pop-up blockers refuse it), then sent to the one-time link. When the browser
 * refuses even that, the link is shown in the dialog.
 */
export function ImpersonateDialog({
  client,
  onDone,
  onClose,
}: DialogProps & { client: { id: string; name: string } }) {
  const [blockedUrl, setBlockedUrl] = useState<string | null>(null);
  return (
    <ActionDialog
      title={t('clients.impersonate.title')}
      submitLabel={t('clients.impersonate.submit')}
      onClose={onClose}
      onSubmit={(reason) => {
        // While a code is still to be asked, a blank tab would pull the focus away from the dialog:
        // then the tab is opened after the answer, still inside the click's activation window.
        const early = isStepUpFresh();
        let tab = early ? window.open('', '_blank') : null;
        if (tab) tab.opener = null;
        return impersonate(client.id, reason).then(
          ({ url }) => {
            tab ??= early ? null : window.open('', '_blank');
            if (!tab) {
              setBlockedUrl(url);
              throw new ApiError(0, 'popup_blocked', t('clients.impersonate.blocked'));
            }
            tab.opener = null;
            tab.location.href = url;
            onDone(t('clients.impersonate.done'));
          },
          (e: unknown) => {
            tab?.close();
            // The 403 text of the shared client is generic; these two have their own.
            if (e instanceof ApiError && e.code === 'impersonation_not_allowed') {
              throw new ApiError(e.status, e.code, t('clients.impersonate.notAllowed'));
            }
            if (e instanceof ApiError && e.code === 'no_owner') {
              throw new ApiError(e.status, e.code, t('clients.impersonate.noOwner'));
            }
            // A reply that is not a cabinet link ends as `bad_response`: the generic error.
            throw e;
          },
        );
      }}
    >
      <p>{client.name}</p>
      <p>{t('clients.impersonate.intro')}</p>
      {blockedUrl ? (
        <p>
          <a href={blockedUrl} target="_blank" rel="noopener noreferrer">
            {t('clients.impersonate.openLink')}
          </a>
        </p>
      ) : null}
    </ActionDialog>
  );
}

/** The first owner of a clinic: invited by e-mail, never given a password by the platform. */
export function InviteOwnerDialog({
  clientId,
  onDone,
  onClose,
}: DialogProps & { clientId: string }) {
  const [email, setEmail] = useState('');
  const [bad, setBad] = useState(false);
  return (
    <ActionDialog
      title={t('clients.inviteOwner.title')}
      submitLabel={t('clients.inviteOwner.submit')}
      onClose={onClose}
      onSubmit={(reason) => {
        const address = email.trim().toLowerCase();
        const valid = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address) && address.length <= 254;
        setBad(!valid);
        if (!valid) return false;
        return inviteOwner(clientId, address, reason).then(({ delivery, devLink }) => {
          if (delivery === 'failed') return onDone(t('clients.inviteOwner.notSent'));
          onDone(
            devLink
              ? t('clients.inviteOwner.devLink').replace('{link}', devLink)
              : t('clients.inviteOwner.sent').replace('{email}', address),
          );
        });
      }}
    >
      <p>{t('clients.inviteOwner.intro')}</p>
      <Field
        label={t('clients.inviteOwner.email')}
        error={bad ? t('clients.inviteOwner.badEmail') : undefined}
      >
        {(a) => (
          <input
            {...a}
            type="email"
            autoComplete="off"
            maxLength={254}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        )}
      </Field>
    </ActionDialog>
  );
}

/** Withdraws the open owner invitation (a lost mail, a wrong address), so a new one can be sent. */
export function RevokeOwnerInvitationDialog({
  clientId,
  onDone,
  onClose,
}: DialogProps & { clientId: string }) {
  return (
    <ActionDialog
      title={t('clients.inviteOwner.revokeTitle')}
      submitLabel={t('clients.inviteOwner.revokeButton')}
      onClose={onClose}
      onSubmit={(reason) =>
        revokeOwnerInvitation(clientId, reason).then(() => onDone(t('clients.inviteOwner.revoked')))
      }
    >
      <p>{t('clients.inviteOwner.revokeIntro')}</p>
    </ActionDialog>
  );
}

/** Soft delete of a client: the consequences, its exact name, a reason (and a code, asked by the API). */
export function DeleteClientDialog({
  client,
  onClose,
}: {
  client: { id: string; name: string };
  onClose: () => void;
}) {
  const [typed, setTyped] = useState('');
  const [wrongName, setWrongName] = useState(false);
  const consequences = useId();
  return (
    <ActionDialog
      title={t('clients.delete.title')}
      submitLabel={t('clients.delete.submit')}
      describedBy={consequences}
      danger
      onClose={onClose}
      onSubmit={(reason) => {
        const same = typed.normalize('NFC').trim() === client.name.normalize('NFC').trim();
        setWrongName(!same);
        if (!same) return false;
        return deleteClient(client.id, typed, reason)
          .catch((e: unknown) => {
            if (e instanceof ApiError && e.code === 'access_open') {
              throw new ApiError(e.status, e.code, t('clients.delete.openAccess'));
            }
            if (e instanceof ApiError && e.code === 'confirm_name_mismatch') {
              throw new ApiError(e.status, e.code, t('clients.statusChange.confirmNameServer'));
            }
            throw e;
          })
          .then(() => {
            setFlash(t('clients.delete.done').replace('{name}', () => client.name));
            window.location.hash = '#/clients';
          });
      }}
    >
      <p id={consequences} className={styles.error}>
        {t('clients.delete.consequences')}
      </p>
      <p>
        <strong>{client.name}</strong>
      </p>
      <Field
        label={t('clients.statusChange.confirmName')}
        error={wrongName ? t('clients.statusChange.confirmNameWrong') : undefined}
      >
        {(a) => (
          <input
            {...a}
            autoComplete="off"
            spellCheck={false}
            maxLength={200}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
          />
        )}
      </Field>
    </ActionDialog>
  );
}
