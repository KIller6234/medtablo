import {
  emailSchema,
  loginNameSchema,
  type AssignableRole,
  type BranchOption,
  type UserView,
} from '@medtablo/shared';
import { useId, useState } from 'react';
import { createUser, setUserEmail, setUserPassword } from '../../api/users.js';
import { setUserBranches } from '../../api/branches.js';
import { t, tf } from '../../i18n/uk.js';
import { FormDialog } from '../../ui/FormDialog.js';
import { BranchField, BranchPicker, canBeLimited, type BranchList } from './BranchPicker.js';
import { Field } from './Field.js';
import { messageOf, passwordProblem } from './password.js';
import { RoleSelect } from './RoleSelect.js';
import styles from './Users.module.css';

export function NewUserDialog({
  branches,
  onClose,
  onCreated,
}: {
  /** Branches of the clinic; with one or none there is nothing to limit. */
  branches: BranchList;
  onClose: () => void;
  onCreated: (user: UserView) => void;
}) {
  const [login, setLogin] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<AssignableRole>('viewer');
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [branchIds, setBranchIds] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const roleId = useId();

  async function submit() {
    const problem = !loginNameSchema.safeParse(login).success
      ? t('users.loginRule')
      : email.trim() && !emailSchema.safeParse(email).success
        ? t('users.emailRule')
        : passwordProblem(password, repeat, login);
    setError(problem);
    if (problem) return;
    setBusy(true);
    try {
      onCreated(
        await createUser({
          login,
          name,
          role,
          password,
          ...(email.trim() ? { email } : {}),
          ...(canBeLimited(role) && branchIds.length > 0 ? { branchIds } : {}),
        }),
      );
    } catch (err) {
      setError(messageOf(err));
      setBusy(false);
    }
  }

  return (
    <FormDialog
      title={t('users.newTitle')}
      submitLabel={t('users.create')}
      error={error}
      busy={busy}
      onSubmit={() => void submit()}
      onCancel={onClose}
    >
      <Field
        label={t('users.login')}
        hint={t('users.loginRule')}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        maxLength={64}
        value={login}
        onValue={setLogin}
      />
      <Field label={t('users.name')} maxLength={100} value={name} onValue={setName} />
      <Field
        label={t('users.emailOptional')}
        hint={t('users.emailHint')}
        type="email"
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        maxLength={254}
        value={email}
        onValue={setEmail}
      />
      <div className={styles.field}>
        <label htmlFor={roleId}>{t('users.role')}</label>
        <RoleSelect id={roleId} value={role} onValue={setRole} />
      </div>
      {canBeLimited(role) ? (
        <BranchField list={branches} value={branchIds} onValue={setBranchIds} />
      ) : null}
      <Field
        label={t('users.password')}
        hint={t('users.passwordRule')}
        type="password"
        autoComplete="new-password"
        value={password}
        onValue={setPassword}
      />
      <Field
        label={t('users.passwordRepeat')}
        type="password"
        autoComplete="new-password"
        value={repeat}
        onValue={setRepeat}
      />
    </FormDialog>
  );
}

export function SetPasswordDialog({
  user,
  onClose,
  onDone,
}: {
  user: UserView;
  onClose: () => void;
  onDone: () => void;
}) {
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit() {
    const problem = passwordProblem(password, repeat, user.login);
    setError(problem);
    if (problem) return;
    setBusy(true);
    try {
      await setUserPassword(user.id, password);
      onDone();
    } catch (err) {
      setError(messageOf(err));
      setBusy(false);
    }
  }

  return (
    <FormDialog
      title={tf('users.resetTitle', { login: user.login })}
      submitLabel={t('users.savePassword')}
      error={error}
      busy={busy}
      onSubmit={() => void submit()}
      onCancel={onClose}
    >
      <p className={styles.hint}>{t('users.resetNote')}</p>
      <Field
        label={t('users.password')}
        hint={t('users.passwordRule')}
        type="password"
        autoComplete="new-password"
        value={password}
        onValue={setPassword}
      />
      <Field
        label={t('users.passwordRepeat')}
        type="password"
        autoComplete="new-password"
        value={repeat}
        onValue={setRepeat}
      />
    </FormDialog>
  );
}

export function EmailDialog({
  user,
  self,
  onClose,
  onDone,
}: {
  user: UserView;
  /** Own address: the current password is asked for. */
  self: boolean;
  onClose: () => void;
  onDone: (user: UserView, cleared: boolean) => void;
}) {
  const [email, setEmail] = useState(user.email ?? '');
  const [current, setCurrent] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save(value: string | null) {
    if (value !== null && !emailSchema.safeParse(value).success) {
      setError(t('users.emailRule'));
      return;
    }
    if (self && !current) {
      setError(t('users.emailPasswordNeeded'));
      return;
    }
    setError(null);
    setBusy(true);
    try {
      onDone(await setUserEmail(user.id, value, self ? current : undefined), value === null);
    } catch (err) {
      setError(messageOf(err));
      setBusy(false);
    }
  }

  return (
    <FormDialog
      title={tf('users.emailTitle', { login: user.login })}
      submitLabel={t('users.emailSave')}
      error={error}
      busy={busy}
      onSubmit={() => void save(email.trim() ? email : null)}
      onCancel={onClose}
    >
      <Field
        label={t('users.email')}
        hint={t('users.emailHint')}
        type="email"
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        maxLength={254}
        value={email}
        onValue={setEmail}
      />
      {self ? (
        <Field
          label={t('users.emailCurrentPassword')}
          type="password"
          autoComplete="current-password"
          value={current}
          onValue={setCurrent}
        />
      ) : null}
    </FormDialog>
  );
}

export function BranchesDialog({
  user,
  branches,
  onClose,
  onDone,
}: {
  user: UserView;
  branches: readonly BranchOption[];
  onClose: () => void;
  onDone: (user: UserView) => void;
}) {
  const [branchIds, setBranchIds] = useState(() =>
    (user.branchIds ?? []).filter((id) => branches.some((b) => b.id === id)),
  );
  // Every stored branch is gone: the account has no access, and "nothing ticked" would give all.
  const [stale] = useState(() => branchIds.length === 0 && (user.branchIds?.length ?? 0) > 0);
  const [grantAll, setGrantAll] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit() {
    if (stale && branchIds.length === 0 && !grantAll) return setError(t('users.branchesPick'));
    setError(null);
    setBusy(true);
    try {
      onDone(await setUserBranches(user.id, branchIds));
    } catch (err) {
      setError(messageOf(err));
      setBusy(false);
    }
  }

  return (
    <FormDialog
      title={tf('users.branchesTitle', { login: user.login })}
      submitLabel={t('users.branchesSave')}
      error={error}
      busy={busy}
      onSubmit={() => void submit()}
      onCancel={onClose}
    >
      {stale ? <p className={styles.hint}>{t('users.branchesStale')}</p> : null}
      <BranchPicker branches={branches} value={branchIds} onValue={setBranchIds} />
      {stale && branchIds.length === 0 ? (
        <label className={styles.check}>
          <input
            type="checkbox"
            checked={grantAll}
            onChange={(e) => setGrantAll(e.target.checked)}
          />
          <span>{t('users.branchesGrantAll')}</span>
        </label>
      ) : null}
    </FormDialog>
  );
}
