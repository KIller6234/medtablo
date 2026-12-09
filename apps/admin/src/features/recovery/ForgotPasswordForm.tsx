import { useEffect, useRef, useState, type FormEvent } from 'react';
import { requestPasswordReset } from '../../api/recovery.js';
import { ApiError } from '../../api/errors.js';
import { t } from '../../i18n/uk.js';
import login from '../login/LoginPage.module.css';
import { Field } from '../users/Field.js';
import styles from './Recovery.module.css';

/** The card of "Забули пароль?" shown instead of the sign-in card. The answer never says whether the account exists. */
export function ForgotPasswordForm({ onBack }: { onBack: () => void }) {
  const [identifier, setIdentifier] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    document.title = t('recovery.forgotDocumentTitle');
  }, []);
  useEffect(() => {
    if (sent) title.current?.focus();
  }, [sent]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!identifier.trim()) {
      setError(t('recovery.identifierRequired'));
      return;
    }
    setError(null);
    setBusy(true);
    try {
      await requestPasswordReset(identifier.trim());
      setSent(true);
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 429
          ? t('recovery.rateLimited')
          : err instanceof ApiError && err.status === 0
            ? t('common.network')
            : t('common.error'),
      );
      setBusy(false);
    }
  }

  if (sent) {
    return (
      <div className={login.card}>
        <h1 ref={title} tabIndex={-1} className={login.title}>
          {t('recovery.forgotTitle')}
        </h1>
        <p role="status" className={styles.ok}>
          {t('recovery.sent')}
        </p>
        <p className={styles.hint}>{t('recovery.noMail')}</p>
        <button type="button" className={styles.link} onClick={onBack}>
          {t('recovery.back')}
        </button>
      </div>
    );
  }
  return (
    <form className={login.card} onSubmit={(e) => void submit(e)} noValidate>
      <h1 className={login.title}>{t('recovery.forgotTitle')}</h1>
      <p className={styles.hint}>{t('recovery.forgotIntro')}</p>
      <Field
        label={t('recovery.identifier')}
        autoComplete="username"
        autoCapitalize="none"
        spellCheck={false}
        maxLength={254}
        autoFocus
        aria-invalid={error ? true : undefined}
        value={identifier}
        onValue={setIdentifier}
      />
      <p role="alert" className={login.error}>
        {error}
      </p>
      <button type="submit" className={login.submit} aria-disabled={busy || undefined}>
        {busy ? t('recovery.sending') : t('recovery.send')}
      </button>
      <button type="button" className={styles.link} onClick={onBack}>
        {t('recovery.back')}
      </button>
    </form>
  );
}
