import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { ApiError } from '../../api/errors.js';
import { useAuth } from '../../app/AuthProvider.js';
import { t } from '../../i18n/uk.js';
import { Logo } from '../../ui/Logo.js';
import styles from './LoginPage.module.css';

/** Server texts are shown only for these codes (apps/server/src/auth); anything else is generic. */
const LOCKED_CODE = 'account_locked';
const RATE_CODE = 'too_many_requests';

function messageFor(e: unknown): string {
  if (!(e instanceof ApiError)) return t('login.unknown');
  if (e.status === 0) return t('common.network');
  if (e.status === 401) return t('login.invalid');
  if (e.status === 403) return t('common.forbidden');
  if (e.status === 423) return e.code === LOCKED_CODE && e.message ? e.message : t('login.locked');
  if (e.status === 429) {
    return e.code === RATE_CODE && e.message ? e.message : t('login.rateLimited');
  }
  return t('login.unknown');
}

interface Problem {
  text: string;
  /** Fields to flag with aria-invalid. */
  fields: readonly ('name' | 'password')[];
  /** Where focus goes: the first empty field for validation, the password after a server error. */
  focus: 'name' | 'password';
}

export function LoginPage() {
  const { login, notice } = useAuth();
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [problem, setProblem] = useState<Problem | null>(null);
  const [pending, setPending] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const errorId = useId();

  useEffect(() => {
    document.title = t('login.documentTitle');
  }, []);

  // Focus after the error is rendered, so the field is not disabled/replaced under the user.
  useEffect(() => {
    if (!problem) return;
    const target = problem.focus === 'name' ? nameRef.current : passwordRef.current;
    target?.focus();
  }, [problem]);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (pending) return;
    const missing = [
      ...(name.trim() ? [] : (['name'] as const)),
      ...(password ? [] : (['password'] as const)),
    ];
    if (missing.length > 0) {
      const text =
        missing.length === 2
          ? t('login.requiredBoth')
          : missing[0] === 'name'
            ? t('login.requiredLogin')
            : t('login.requiredPassword');
      setProblem({ text, fields: missing, focus: missing[0] ?? 'password' });
      return;
    }
    setPending(true);
    setProblem(null);
    try {
      await login(name.trim(), password);
    } catch (err) {
      setProblem({
        text: messageFor(err),
        fields: err instanceof ApiError && err.status === 401 ? ['name', 'password'] : [],
        focus: 'password',
      });
      setPending(false);
    }
  }

  const invalid = (field: 'name' | 'password') =>
    problem?.fields.includes(field) ? ('true' as const) : undefined;

  return (
    <main className={styles.wrap}>
      <div className={styles.brand}>
        <Logo size={44} />
        <span className={styles.brandName}>{t('app.title')}</span>
      </div>
      <form className={styles.card} onSubmit={(e) => void onSubmit(e)} noValidate>
        <h1 className={styles.title}>{t('login.title')}</h1>
        {notice ? (
          <p role="status" className={styles.notice}>
            {notice}
          </p>
        ) : null}
        <div className={styles.field}>
          <label htmlFor="login-name">{t('login.login')}</label>
          <input
            id="login-name"
            ref={nameRef}
            name="username"
            autoComplete="username"
            autoFocus
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            aria-invalid={invalid('name')}
            aria-describedby={problem ? errorId : undefined}
          />
        </div>
        <div className={styles.field}>
          <label htmlFor="login-password">{t('login.password')}</label>
          <input
            id="login-password"
            ref={passwordRef}
            name="password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-invalid={invalid('password')}
            aria-describedby={problem ? errorId : undefined}
          />
        </div>
        {problem ? (
          <p id={errorId} role="alert" className={styles.error}>
            {problem.text}
          </p>
        ) : null}
        <button type="submit" className={styles.submit} aria-disabled={pending}>
          {pending ? t('login.pending') : t('login.submit')}
        </button>
      </form>
    </main>
  );
}
