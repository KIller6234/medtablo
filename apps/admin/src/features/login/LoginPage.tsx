import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { publicBranding, type PublicBranding } from '../../api/branding.js';
import { ApiError } from '../../api/errors.js';
import { useAuth } from '../../app/AuthProvider.js';
import { t, tf } from '../../i18n/uk.js';
import { clinicFromPath } from '../../lib/clinicAddress.js';
import { textOn } from '../../lib/contrast.js';
import { Logo } from '../../ui/Logo.js';
import { ForgotPasswordForm } from '../recovery/ForgotPasswordForm.js';
import recovery from '../recovery/Recovery.module.css';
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

/** The branding of the clinic in the address; `undefined` while it is still loading. */
function useClinic() {
  const [key] = useState(() => clinicFromPath(window.location.pathname, import.meta.env.BASE_URL));
  const [branding, setBranding] = useState<PublicBranding | null | undefined>(
    key ? undefined : null,
  );
  useEffect(() => {
    if (!key) return;
    const ctrl = new AbortController();
    publicBranding(key, ctrl.signal)
      .then(setBranding)
      // No branding is not an error for the visitor: the ordinary page still signs in.
      .catch(() => {
        if (!ctrl.signal.aborted) setBranding(null);
      });
    return () => ctrl.abort();
  }, [key]);
  // The server positively knows no such clinic: sign in as on the general page.
  const unknown = branding !== null && branding !== undefined && branding.name === null;
  return { clinic: key && !unknown ? key : undefined, branding };
}

function Brand({ branding }: { branding: PublicBranding | null | undefined }) {
  if (branding === undefined) return <div className={styles.brand} />;
  if (!branding?.name) {
    return (
      <div className={styles.brand}>
        <Logo size={44} />
        <span className={styles.brandName}>{t('app.title')}</span>
      </div>
    );
  }
  const { name, logoUrl, color } = branding;
  return (
    <div
      className={`${styles.brand} ${styles.clinic}`}
      style={color ? { background: color, color: textOn(color) } : undefined}
    >
      {/* Decorative: the name stands next to it. */}
      {logoUrl ? <img className={styles.clinicLogo} src={logoUrl} alt="" /> : null}
      <span className={styles.clinicName}>{name}</span>
    </div>
  );
}

/** The clinic's footer line (P2.14): plain text, escaped by React, never a link. */
function Footer({ text }: { text: string | null }) {
  return text ? <p className={styles.footer}>{text}</p> : null;
}

export function LoginPage() {
  const { clinic, branding } = useClinic();
  const clinicName = branding?.name;
  const color = branding?.name ? branding.color : null;
  const footer = branding?.name ? branding.footer : null;
  const { login, notice } = useAuth();
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [problem, setProblem] = useState<Problem | null>(null);
  const [pending, setPending] = useState(false);
  const [forgot, setForgot] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const errorId = useId();

  useEffect(() => {
    document.title = clinicName
      ? tf('login.clinicDocumentTitle', { name: clinicName })
      : t('login.documentTitle');
  }, [clinicName]);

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
      await login(name.trim(), password, clinic);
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

  if (forgot) {
    return (
      <main className={styles.wrap}>
        <Brand branding={branding} />
        <ForgotPasswordForm onBack={() => setForgot(false)} />
        <Footer text={footer} />
      </main>
    );
  }

  return (
    <main className={styles.wrap}>
      <Brand branding={branding} />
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
        <button
          type="submit"
          className={color ? `${styles.submit} ${styles.branded}` : styles.submit}
          style={color ? { background: color, color: textOn(color) } : undefined}
          aria-disabled={pending}
        >
          {pending ? t('login.pending') : t('login.submit')}
        </button>
        <button type="button" className={recovery.link} onClick={() => setForgot(true)}>
          {t('login.forgot')}
        </button>
      </form>
      <Footer text={footer} />
    </main>
  );
}
