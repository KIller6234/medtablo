import { loginNameSchema } from '@medtablo/shared';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { acceptInvitation } from '../../api/recovery.js';
import { ApiError } from '../../api/errors.js';
import { t } from '../../i18n/uk.js';
import { Logo } from '../../ui/Logo.js';
import login from '../login/LoginPage.module.css';
import { Field } from '../users/Field.js';
import { passwordProblem } from '../users/password.js';
import styles from './Recovery.module.css';
import { useOneTimeToken } from './useOneTimeToken.js';

type View = 'form' | 'done' | 'invalid';

function messageFor(e: unknown): string {
  if (!(e instanceof ApiError)) return t('common.error');
  if (e.status === 0) return t('common.network');
  if (e.status === 429) return t('recovery.rateLimited');
  if (e.code === 'login_taken' || e.code === 'login_reserved') return t('recovery.loginTaken');
  if (e.code === 'limit_reached' || e.code === 'too_many_users') return t('recovery.limitReached');
  if (e.code === 'access_suspended') return t('recovery.accessSuspended');
  if (e.code === 'access_closed') return t('recovery.accessClosed');
  if (e.code === 'owner_exists') return t('recovery.ownerExists');
  if (e.code === 'validation_error') return t('recovery.loginRule');
  return t('common.error');
}

/** `/organization/invite#token=...`: the invited person chooses the login and the password. */
export function InvitePage({ home }: { home: string }) {
  const token = useOneTimeToken();
  const [view, setView] = useState<View>(token ? 'form' : 'invalid');
  const [name, setName] = useState('');
  const [loginValue, setLoginValue] = useState('');
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [error, setError] = useState<string | null>(null);
  /** The field the message is about; it is flagged invalid for assistive technology. */
  const [bad, setBad] = useState<'login' | 'password' | null>(null);
  const [busy, setBusy] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    document.title = t('recovery.inviteDocumentTitle');
  }, []);
  // Focus moves to the new heading when the view changes (done / invalid).
  useEffect(() => {
    if (view !== 'form') title.current?.focus();
  }, [view]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || !token) return;
    const loginBad = !loginNameSchema.safeParse(loginValue).success;
    const problem = loginBad
      ? t('recovery.loginRule')
      : passwordProblem(password, repeat, loginValue);
    setError(problem);
    setBad(problem ? (loginBad ? 'login' : 'password') : null);
    if (problem) return;
    setBusy(true);
    try {
      await acceptInvitation({
        token,
        login: loginValue,
        name,
        password,
      });
      setView('done');
    } catch (err) {
      if (err instanceof ApiError && err.code === 'invalid_invitation') setView('invalid');
      else {
        setError(messageFor(err));
        setBad(err instanceof ApiError && err.status === 409 ? 'login' : null);
      }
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
            {done ? t('recovery.inviteTitle') : t('recovery.inviteInvalidTitle')}
          </h1>
          <p role={done ? 'status' : undefined} className={done ? styles.ok : undefined}>
            {done ? t('recovery.inviteDone') : t('recovery.inviteInvalidText')}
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
        <h1 className={login.title}>{t('recovery.inviteTitle')}</h1>
        <p className={styles.hint}>{t('recovery.inviteIntro')}</p>
        <Field
          label={t('recovery.login')}
          hint={t('recovery.loginRule')}
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={64}
          autoFocus
          aria-invalid={bad === 'login' ? true : undefined}
          value={loginValue}
          onValue={setLoginValue}
        />
        <Field
          label={t('recovery.name')}
          autoComplete="name"
          maxLength={100}
          value={name}
          onValue={setName}
        />
        <Field
          label={t('recovery.password')}
          hint={t('recovery.passwordRule')}
          type="password"
          autoComplete="new-password"
          aria-invalid={bad === 'password' ? true : undefined}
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
          {busy ? t('recovery.invitePending') : t('recovery.inviteSubmit')}
        </button>
      </form>
    </main>
  );
}
