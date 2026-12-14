import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { ApiError } from '../../api/errors.js';
import { useAuth } from '../../app/AuthProvider.js';
import { t } from '../../i18n/uk.js';
import { cabinetPath } from '../../lib/cabinet.js';
import styles from './LoginPage.module.css';

function messageFor(e: unknown): string {
  if (!(e instanceof ApiError)) return t('login.unknown');
  if (e.status === 0) return t('common.network');
  if (e.status === 401) return t('login.invalid');
  if (e.status === 403) return t('common.forbidden');
  if (e.status === 423) return t('login.locked');
  if (e.status === 429) return t('login.rateLimited');
  return t('login.unknown');
}

type Field = 'email' | 'password' | 'code';
interface Problem {
  text: string;
  /** Fields to flag with aria-invalid. */
  fields: readonly Field[];
  focus: Field;
}

export function LoginPage({ notice }: { notice: string | null }) {
  const { login } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [problem, setProblem] = useState<Problem | null>(null);
  const [pending, setPending] = useState(false);
  const refs = {
    email: useRef<HTMLInputElement>(null),
    password: useRef<HTMLInputElement>(null),
    code: useRef<HTMLInputElement>(null),
  };
  const errorId = useId();
  const hintId = useId();

  useEffect(() => {
    document.title = `${t('login.documentTitle')} — ${t('app.documentTitle')}`;
  }, []);

  // Focus after the error is rendered. The refs are stable objects.
  useEffect(() => {
    if (problem) refs[problem.focus].current?.focus();
  }, [problem]);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (pending) return;
    const digits = code.replace(/\s/g, '');
    const invalid: [Field, boolean, string][] = [
      ['email', !email.trim(), t('login.requiredEmail')],
      ['password', !password, t('login.requiredPassword')],
      ['code', !/^\d{6}$/.test(digits), t('login.requiredCode')],
    ];
    const missing = invalid.filter(([, bad]) => bad);
    const first = missing[0];
    if (first) {
      setProblem({ text: first[2], fields: missing.map(([f]) => f), focus: first[0] });
      return;
    }
    setPending(true);
    setProblem(null);
    try {
      await login({ email: email.trim(), password, code: digits });
    } catch (err) {
      // A code works once: whatever happened, the next attempt needs a new one.
      setCode('');
      setProblem({
        text: messageFor(err),
        fields: err instanceof ApiError && err.status === 401 ? ['email', 'password', 'code'] : [],
        focus: 'password',
      });
      setPending(false);
    }
  }

  const field = (name: Field) => ({
    ref: refs[name],
    id: `login-${name}`,
    name,
    required: true,
    'aria-invalid': problem?.fields.includes(name) ? true : undefined,
  });
  const described = problem ? errorId : undefined;

  return (
    <main className={styles.wrap}>
      <form className={styles.card} onSubmit={(e) => void onSubmit(e)} noValidate>
        <p className={styles.brand}>
          <strong>{t('app.title')}</strong> {t('app.subtitle')}
        </p>
        <h1>{t('login.title')}</h1>
        {notice ? (
          <p role="status" className={styles.notice}>
            {notice}
          </p>
        ) : null}
        <div className={styles.field}>
          <label htmlFor="login-email">{t('login.email')}</label>
          <input
            {...field('email')}
            type="email"
            autoComplete="username"
            autoFocus
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            aria-describedby={described}
          />
        </div>
        <div className={styles.field}>
          <label htmlFor="login-password">{t('login.password')}</label>
          <input
            {...field('password')}
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-describedby={described}
          />
        </div>
        <div className={styles.field}>
          <label htmlFor="login-code">{t('login.code')}</label>
          <input
            {...field('code')}
            className={styles.code}
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={7}
            value={code}
            onChange={(e) => setCode(e.target.value)}
            aria-describedby={problem ? `${errorId} ${hintId}` : hintId}
          />
          <span id={hintId} className={styles.hint}>
            {t('login.codeHint')}
          </span>
        </div>
        {problem ? (
          <p id={errorId} role="alert" className={styles.error}>
            {problem.text}
          </p>
        ) : null}
        <button type="submit" className={styles.submit} aria-disabled={pending}>
          {pending ? t('login.pending') : t('login.submit')}
        </button>
        <a className={styles.clinics} href={cabinetPath('login')}>
          {t('login.clinicsLink')}
        </a>
      </form>
    </main>
  );
}
