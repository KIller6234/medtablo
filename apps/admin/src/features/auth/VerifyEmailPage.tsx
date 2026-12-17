import { useEffect, useRef, useState } from 'react';
import { confirmEmail } from '../../api/emailVerification.js';
import { ApiError } from '../../api/errors.js';
import { t } from '../../i18n/uk.js';
import { Logo } from '../../ui/Logo.js';
import login from '../login/LoginPage.module.css';
import styles from '../recovery/Recovery.module.css';
import { useOneTimeToken } from '../recovery/useOneTimeToken.js';

type View = 'working' | 'done' | 'invalid' | 'failed';

/** `<base>verify-email#token=...`: the link of the confirmation mail (ADR 0028). Needs no session. */
export function VerifyEmailPage({ home }: { home: string }) {
  const token = useOneTimeToken();
  const [view, setView] = useState<View>(token ? 'working' : 'invalid');
  const title = useRef<HTMLHeadingElement>(null);
  const started = useRef(false);

  useEffect(() => {
    document.title = t('emailVerification.pageTitle');
  }, []);
  useEffect(() => {
    // One use only: a development double-render must not spend the one-time link twice.
    if (!token || started.current) return;
    started.current = true;
    confirmEmail(token).then(
      () => setView('done'),
      (e: unknown) =>
        setView(
          e instanceof ApiError && e.code === 'invalid_verification_link' ? 'invalid' : 'failed',
        ),
    );
  }, [token]);
  useEffect(() => {
    if (view !== 'working') title.current?.focus();
  }, [view]);

  const text: Record<View, string> = {
    working: t('emailVerification.working'),
    done: t('emailVerification.done'),
    invalid: t('emailVerification.invalid'),
    failed: t('emailVerification.pageFailed'),
  };
  return (
    <main className={login.wrap}>
      <Logo size={44} />
      <div className={login.card}>
        <h1 ref={title} tabIndex={-1} className={login.title}>
          {t('emailVerification.pageTitle')}
        </h1>
        <p
          role={view === 'invalid' || view === 'failed' ? 'alert' : 'status'}
          className={view === 'done' ? styles.ok : undefined}
        >
          {text[view]}
        </p>
        {view === 'working' ? null : (
          <a className={styles.link} href={home}>
            {t('emailVerification.toLogin')}
          </a>
        )}
      </div>
    </main>
  );
}
