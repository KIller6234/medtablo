// First run of the platform (ADR 0023): the link of `create-superadmin` brings the person here to
// choose a password and bind an authenticator. The token is read once, removed from the address
// bar and kept in memory only; there is no session and no navigation inside the platform yet.
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { completeSetup, inspectSetupLink, startSetup, type SetupStart } from '../../api/setup.js';
import { ApiError } from '../../api/errors.js';
import { t } from '../../i18n/uk.js';
import login from '../login/LoginPage.module.css';
import { QrCode } from './QrCode.js';
import styles from './SetupPage.module.css';

// Under the build's base (`/admin/`, ADR 0027); the dev server serves the same.
export const SETUP_PATH = `${import.meta.env.BASE_URL.replace(/\/+$/, '')}/setup`;
const MIN_PASSWORD = 12;

type Phase =
  | { name: 'checking' }
  | { name: 'invalid'; message: string }
  | { name: 'password'; email: string }
  | { name: 'code'; email: string; started: SetupStart }
  | { name: 'done' };

const invalidFrom = (e: unknown): string => {
  if (e instanceof ApiError && e.status === 0) return e.message;
  if (e instanceof ApiError && e.status === 429) return t('setup.rateLimited');
  if (e instanceof ApiError && e.code === 'setup_attempts_exceeded') {
    return t('setup.attemptsExceeded');
  }
  return t('setup.invalidText');
};

/** The link is `/setup#token=…`: a fragment is never sent to a server or in Referer. */
const takeToken = (): string =>
  new URLSearchParams(window.location.hash.replace(/^#/, '')).get('token') ?? '';

const groups = (secret: string) => secret.replace(/(.{4})(?=.)/g, '$1 ');

export function SetupPage() {
  // The initial state keeps the token across a StrictMode re-render; the effect removes it from the address.
  const [token] = useState(takeToken);
  const [phase, setPhase] = useState<Phase>({ name: 'checking' });
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [code, setCode] = useState('');
  const [problem, setProblem] = useState<{
    text: string;
    focus: 'password' | 'repeat' | 'code';
  } | null>(null);
  const [pending, setPending] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  const refs = {
    password: useRef<HTMLInputElement>(null),
    repeat: useRef<HTMLInputElement>(null),
    code: useRef<HTMLInputElement>(null),
  };
  const errorId = useId();
  const hintId = useId();

  useEffect(() => {
    // Not in the history, not in Referer, not in a bookmark made by mistake.
    window.history.replaceState(window.history.state, '', SETUP_PATH);
    document.title = `${t('setup.documentTitle')} — ${t('app.documentTitle')}`;
  }, []);

  useEffect(() => {
    if (!token) {
      setPhase({ name: 'invalid', message: t('setup.invalidText') });
      return;
    }
    const ctrl = new AbortController();
    inspectSetupLink(token, ctrl.signal)
      .then((email) => setPhase({ name: 'password', email }))
      .catch((e: unknown) => {
        if (!ctrl.signal.aborted) setPhase({ name: 'invalid', message: invalidFrom(e) });
      });
    return () => ctrl.abort();
  }, [token]);

  // After a step the heading takes the focus, so a screen reader starts on the new content.
  useEffect(() => {
    // The password step puts the focus on its first field instead.
    if (phase.name !== 'checking' && phase.name !== 'password') title.current?.focus();
  }, [phase.name]);

  useEffect(() => {
    if (problem) refs[problem.focus].current?.focus();
  }, [problem]);

  async function onPassword(e: FormEvent) {
    e.preventDefault();
    if (pending || phase.name !== 'password') return;
    const fail = (text: string, focus: 'password' | 'repeat') => setProblem({ text, focus });
    if (!password) return fail(t('setup.requiredPassword'), 'password');
    if (password.length < MIN_PASSWORD) return fail(t('setup.tooShort'), 'password');
    if (password !== repeat) return fail(t('setup.mismatch'), 'repeat');
    setPending(true);
    setProblem(null);
    try {
      const started = await startSetup(token, password);
      // The password stays in memory only until the next step is shown.
      setPassword('');
      setRepeat('');
      setPhase({ name: 'code', email: phase.email, started });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'weak_password') fail(err.message, 'password');
      else if (err instanceof ApiError && err.status === 0) fail(err.message, 'password');
      else setPhase({ name: 'invalid', message: invalidFrom(err) });
    } finally {
      setPending(false);
    }
  }

  async function onCode(e: FormEvent) {
    e.preventDefault();
    if (pending || phase.name !== 'code') return;
    const digits = code.replace(/\s/g, '');
    if (!/^\d{6}$/.test(digits))
      return setProblem({ text: t('setup.requiredCode'), focus: 'code' });
    setPending(true);
    setProblem(null);
    try {
      await completeSetup(token, phase.started.state, digits);
      setPhase({ name: 'done' });
    } catch (err) {
      setCode('');
      if (err instanceof ApiError && err.code === 'invalid_code') {
        setProblem({ text: t('setup.invalidCode'), focus: 'code' });
      } else if (err instanceof ApiError && err.status === 0) {
        setProblem({ text: err.message, focus: 'code' });
      } else {
        setPhase({ name: 'invalid', message: invalidFrom(err) });
      }
    } finally {
      setPending(false);
    }
  }

  const heading = (text: string) => (
    <h1 ref={title} tabIndex={-1} className={styles.title}>
      {text}
    </h1>
  );
  const brand = (
    <p className={login.brand}>
      <strong>{t('app.title')}</strong> {t('app.subtitle')}
    </p>
  );
  const error = problem ? (
    <p id={errorId} role="alert" className={login.error}>
      {problem.text}
    </p>
  ) : null;
  const invalid = (name: 'password' | 'repeat' | 'code') =>
    problem?.focus === name ? true : undefined;

  if (phase.name === 'checking') {
    return (
      <main className={login.wrap}>
        <div className={`${login.card} ${styles.card}`}>
          {brand}
          <p role="status">{t('setup.loading')}</p>
        </div>
      </main>
    );
  }

  if (phase.name === 'invalid') {
    return (
      <main className={login.wrap}>
        <div className={`${login.card} ${styles.card}`}>
          {brand}
          {heading(t('setup.invalidTitle'))}
          <p role="alert" className={login.error}>
            {phase.message}
          </p>
        </div>
      </main>
    );
  }

  if (phase.name === 'done') {
    return (
      <main className={login.wrap}>
        <div className={`${login.card} ${styles.card}`}>
          {brand}
          {heading(t('setup.doneTitle'))}
          <p role="status" className={login.notice}>
            {t('setup.doneText')}
          </p>
          <a className={`${login.submit} ${styles.link}`} href={import.meta.env.BASE_URL}>
            {t('setup.toLogin')}
          </a>
        </div>
      </main>
    );
  }

  if (phase.name === 'password') {
    return (
      <main className={login.wrap}>
        <form
          className={`${login.card} ${styles.card}`}
          onSubmit={(e) => void onPassword(e)}
          noValidate
        >
          {brand}
          {heading(t('setup.title'))}
          <p className={styles.step}>{t('setup.stepOne')}</p>
          <p className={styles.account}>
            <span>{t('setup.account')}: </span>
            <strong>{phase.email}</strong>
          </p>
          <div className={login.field}>
            <label htmlFor="setup-password">{t('setup.password')}</label>
            <input
              ref={refs.password}
              id="setup-password"
              name="password"
              type="password"
              autoComplete="new-password"
              required
              autoFocus
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              aria-invalid={invalid('password')}
              aria-describedby={problem ? `${hintId} ${errorId}` : hintId}
            />
            <span id={hintId} className={login.hint}>
              {t('setup.passwordHint')}
            </span>
          </div>
          <div className={login.field}>
            <label htmlFor="setup-repeat">{t('setup.passwordRepeat')}</label>
            <input
              ref={refs.repeat}
              id="setup-repeat"
              name="repeat"
              type="password"
              autoComplete="new-password"
              required
              value={repeat}
              onChange={(e) => setRepeat(e.target.value)}
              aria-invalid={invalid('repeat')}
              aria-describedby={problem ? errorId : undefined}
            />
          </div>
          {error}
          <button type="submit" className={login.submit} aria-disabled={pending}>
            {pending ? t('setup.pending') : t('setup.next')}
          </button>
        </form>
      </main>
    );
  }

  return (
    <main className={login.wrap}>
      <form className={`${login.card} ${styles.card}`} onSubmit={(e) => void onCode(e)} noValidate>
        {brand}
        {heading(t('setup.title'))}
        <p className={styles.step}>{t('setup.stepTwo')}</p>
        <p>{t('setup.scanIntro')}</p>
        <div className={styles.qr}>
          <QrCode text={phase.started.uri} label={t('setup.qrLabel')} />
        </div>
        <p>{t('setup.secretIntro')}</p>
        <p className={styles.secret} role="group" aria-label={t('setup.secretLabel')}>
          <code>{groups(phase.started.secret)}</code>
        </p>
        <div className={login.field}>
          <label htmlFor="setup-code">{t('setup.code')}</label>
          <input
            ref={refs.code}
            id="setup-code"
            name="code"
            className={login.code}
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={7}
            required
            value={code}
            onChange={(e) => setCode(e.target.value)}
            aria-invalid={invalid('code')}
            aria-describedby={problem ? `${hintId} ${errorId}` : hintId}
          />
          <span id={hintId} className={login.hint}>
            {t('setup.codeHint')}
          </span>
        </div>
        {error}
        <button type="submit" className={login.submit} aria-disabled={pending}>
          {pending ? t('setup.pending') : t('setup.confirm')}
        </button>
      </form>
    </main>
  );
}
