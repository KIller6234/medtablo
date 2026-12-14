import { useEffect, useRef, useState } from 'react';
import { exchangeTicket } from '../../api/auth.js';
import { ApiError } from '../../api/errors.js';
import { t } from '../../i18n/uk.js';
import { Logo } from '../../ui/Logo.js';
import styles from './Support.module.css';

type State = { kind: 'working' } | { kind: 'invalid'; note: string | null };

/**
 * `/organization/impersonate#ticket=...`: trades the one-time ticket from the superadmin for a session.
 * The ticket leaves the address bar before anything is sent, so it cannot be copied or bookmarked.
 */
export function ImpersonatePage({ onDone, home }: { onDone: () => void; home: string }) {
  // Read once, while the address still has it (a StrictMode re-run must not see it gone).
  const [ticket] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get('ticket'));
  const [state, setState] = useState<State>(
    ticket ? { kind: 'working' } : { kind: 'invalid', note: null },
  );
  const started = useRef(false);
  const workingTitle = useRef<HTMLHeadingElement>(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    workingTitle.current?.focus();
    document.title = t('impersonation.documentTitle');
    window.history.replaceState(null, '', window.location.pathname);
    // The ticket works once: a second send (StrictMode runs effects twice) would fail it.
    if (!ticket || started.current) return;
    started.current = true;
    exchangeTicket(ticket)
      .then(() => {
        window.history.replaceState(null, '', home);
        if (alive.current) onDone();
      })
      .catch((e: unknown) => {
        if (!alive.current) return;
        setState({
          kind: 'invalid',
          note: e instanceof ApiError && e.status === 0 ? t('common.network') : null,
        });
      });
  }, [ticket, home, onDone]);

  if (state.kind === 'working') {
    return (
      <main className={styles.page}>
        <h1 ref={workingTitle} tabIndex={-1} className={styles.pageTitle}>
          {t('impersonation.working')}
        </h1>
      </main>
    );
  }
  return (
    <main className={styles.page}>
      <Logo size={44} />
      <h1 className={styles.pageTitle}>{t('impersonation.invalidTitle')}</h1>
      <p>{t('impersonation.invalidText')}</p>
      {state.note ? <p role="alert">{state.note}</p> : null}
      <a className={styles.pageLink} href={home}>
        {t('impersonation.toLogin')}
      </a>
    </main>
  );
}
