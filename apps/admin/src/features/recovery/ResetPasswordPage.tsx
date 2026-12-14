import { newPasswordSchema } from '@medtablo/shared';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { confirmPasswordReset } from '../../api/recovery.js';
import { ApiError } from '../../api/errors.js';
import { t } from '../../i18n/uk.js';
import { Logo } from '../../ui/Logo.js';
import login from '../login/LoginPage.module.css';
import { Field } from '../users/Field.js';
import styles from './Recovery.module.css';
import { useOneTimeToken } from './useOneTimeToken.js';

type View = 'form' | 'done' | 'invalid';

function messageFor(e: unknown): string {
  if (!(e instanceof ApiError)) return t('common.error');
  if (e.status === 0) return t('common.network');
  if (e.status === 429) return t('recovery.rateLimited');
  if (e.code === 'password_is_login') return t('recovery.passwordIsLogin');
  return t('common.error');
}

/** `/organization/reset-password#token=...`: the new password for the link of a "forgot password" mail. */
export function ResetPasswordPage({ home }: { home: string }) {
  const token = useOneTimeToken();
  const [view, setView] = useState<View>(token ? 'form' : 'invalid');
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    document.title = t('recovery.resetDocumentTitle');
  }, []);
  useEffect(() => {
    if (view !== 'form') title.current?.focus();
  }, [view]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || !token) return;
    const problem = !newPasswordSchema.safeParse(password).success
      ? t('recovery.passwordRule')
      : password !== repeat
        ? t('recovery.passwordMismatch')
        : null;
    setError(problem);
    if (problem) return;
    setBusy(true);
    try {
      await confirmPasswordReset({ token, password });
      setView('done');
    } catch (err) {
      if (err instanceof ApiError && err.code === 'invalid_reset_link') setView('invalid');
      else setError(messageFor(err));
      setBusy(false);
    }
  }

  if (view !== 'form') {
    const done = view === 'done';
    return (
      <main className={login.wrap}>
        <Logo size={44} />
        <div className={login.card}>
          <h1 ref={title} tabIndex={-1} className={login.title}>
            {done ? t('recovery.resetTitle') : t('recovery.resetInvalidTitle')}
          </h1>
          <p role={done ? 'status' : undefined} className={done ? styles.ok : undefined}>
            {done ? t('recovery.resetDone') : t('recovery.resetInvalidText')}
          </p>
          <a className={styles.link} href={home}>
            {t('recovery.toLogin')}
          </a>
        </div>
      </main>
    );
  }
  return (
    <main className={login.wrap}>
      <Logo size={44} />
      <form className={login.card} onSubmit={(e) => void submit(e)} noValidate>
        <h1 className={login.title}>{t('recovery.resetTitle')}</h1>
        <p className={styles.hint}>{t('recovery.resetIntro')}</p>
        <Field
          label={t('recovery.password')}
          hint={t('recovery.passwordRule')}
          type="password"
          autoComplete="new-password"
          autoFocus
          aria-invalid={error ? true : undefined}
          value={password}
          onValue={setPassword}
        />
        <Field
          label={t('recovery.passwordRepeat')}
          type="password"
          autoComplete="new-password"
          value={repeat}
          onValue={setRepeat}
        />
        <p role="alert" className={login.error}>
          {error}
        </p>
        <button type="submit" className={login.submit} aria-disabled={busy || undefined}>
          {busy ? t('recovery.resetPending') : t('recovery.resetSubmit')}
        </button>
      </form>
    </main>
  );
}
