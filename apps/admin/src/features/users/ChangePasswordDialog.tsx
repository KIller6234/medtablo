import { useState } from 'react';
import { changeOwnPassword } from '../../api/users.js';
import { t } from '../../i18n/uk.js';
import { FormDialog } from '../../ui/FormDialog.js';
import { Field } from './Field.js';
import { messageOf, passwordProblem } from './password.js';

/** Own password (every role): the current one is required; other devices are signed out. */
export function ChangePasswordDialog({
  login = '',
  onClose,
  onDone,
}: {
  login?: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit() {
    const problem = !current ? t('users.currentRequired') : passwordProblem(next, repeat, login);
    setError(problem);
    if (problem) return;
    setBusy(true);
    try {
      await changeOwnPassword({ currentPassword: current, newPassword: next });
      onDone();
    } catch (err) {
      setError(messageOf(err));
      setBusy(false);
    }
  }

  return (
    <FormDialog
      title={t('users.ownTitle')}
      submitLabel={t('users.savePassword')}
      error={error}
      busy={busy}
      onSubmit={() => void submit()}
      onCancel={onClose}
    >
      <Field
        label={t('users.currentPassword')}
        type="password"
        autoComplete="current-password"
        value={current}
        onValue={setCurrent}
      />
      <Field
        label={t('users.newPassword')}
        hint={t('users.passwordRule')}
        type="password"
        autoComplete="new-password"
        value={next}
        onValue={setNext}
      />
      <Field
        label={t('users.newPasswordRepeat')}
        type="password"
        autoComplete="new-password"
        value={repeat}
        onValue={setRepeat}
      />
    </FormDialog>
  );
}
