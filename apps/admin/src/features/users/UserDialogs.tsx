import { loginNameSchema, type AssignableRole, type UserView } from '@medtablo/shared';
import { useId, useState } from 'react';
import { createUser, setUserPassword } from '../../api/users.js';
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
  const [role, setRole] = useState<AssignableRole>('viewer');
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const roleId = useId();

  async function submit() {
    const problem = !loginNameSchema.safeParse(login).success
      ? t('users.loginRule')
      : passwordProblem(password, repeat, login);
    setError(problem);
    if (problem) return;
    setBusy(true);
    try {
      onCreated(await createUser({ login, name, role, password }));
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
