import { emailSchema, loginNameSchema, type AssignableRole, type UserView } from '@medtablo/shared';
import { useId, useState } from 'react';
import { createUser, setUserEmail, setUserPassword } from '../../api/users.js';
import { t, tf } from '../../i18n/uk.js';
import { FormDialog } from '../../ui/FormDialog.js';
import { Field } from './Field.js';
import { messageOf, passwordProblem } from './password.js';
import { RoleSelect } from './RoleSelect.js';
import styles from './Users.module.css';

export function NewUserDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (user: UserView) => void;
}) {
  const [login, setLogin] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<AssignableRole>('viewer');
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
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
        await createUser({ login, name, role, password, ...(email.trim() ? { email } : {}) }),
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
