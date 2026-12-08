import { useEffect, useMemo, useRef, useState } from 'react';
import type { PlatformUser } from '../api/auth.js';
import { t } from '../i18n/uk.js';
import { useAuth } from './AuthProvider.js';
import { useRoute } from './router.js';
import { sectionsFor, type Section } from './sections.js';
import { MenuIcon, SectionIcon } from './Icons.js';
import styles from './Shell.module.css';

export function Shell({
  user,
  focusTitleOnMount,
}: {
  user: PlatformUser;
  /** After a sign-in the focused form field is gone: put the focus on the <h1>. */
  focusTitleOnMount: boolean;
}) {
  const { logout } = useAuth();
  const sections = useMemo(() => sectionsFor(user.role), [user.role]);
  const current = useRoute(sections.map((s) => s.id) as [Section['id'], ...Section['id'][]]);
  const active = sections.find((s) => s.id === current)!;
  const titleRef = useRef<HTMLHeadingElement>(null);
  const shown = useRef(current);
  const [logoutFailed, setLogoutFailed] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const title = t(active.labelKey);
  const Page = active.component;

  useEffect(() => {
    if (focusTitleOnMount) titleRef.current?.focus();
  }, [focusTitleOnMount]);

  // On a change of section move the focus to its heading (compared with the one shown before, not a
  // "first render" flag: StrictMode runs effects twice).
  useEffect(() => {
    if (shown.current === current) return;
    shown.current = current;
    titleRef.current?.focus();
  }, [current]);

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [menuOpen]);

  useEffect(() => {
    document.title = `${title} — ${t('app.documentTitle')}`;
  }, [title]);

  async function onLogout() {
    setLogoutFailed(false);
    try {
      await logout();
    } catch {
      setLogoutFailed(true);
    }
  }

  return (
    <div className={styles.shell}>
      <a
        className={styles.skip}
        href="#main"
        onClick={(e) => {
          e.preventDefault();
          titleRef.current?.focus();
        }}
      >
        {t('shell.skipLink')}
      </a>
      <aside className={styles.side} data-open={menuOpen}>
        <p className={styles.brand}>
          <strong>{t('app.title')}</strong>
          <span>{t('app.subtitle')}</span>
        </p>
        <nav aria-label={t('shell.navLabel')}>
          <ul className={styles.list}>
            {sections.map((s) => (
              <li key={s.id}>
                <a
                  className={styles.link}
                  href={`#/${s.id}`}
                  aria-current={s.id === current ? 'page' : undefined}
                  onClick={() => setMenuOpen(false)}
                >
                  <SectionIcon id={s.id} />
                  {t(s.labelKey)}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      </aside>
      {menuOpen ? (
        <div className={styles.backdrop} aria-hidden="true" onClick={() => setMenuOpen(false)} />
      ) : null}
      <div className={styles.column}>
        <header className={styles.top}>
          <button
            type="button"
            className={styles.menu}
            aria-expanded={menuOpen}
            aria-label={menuOpen ? t('shell.closeMenu') : t('shell.menu')}
            onClick={() => setMenuOpen((v) => !v)}
          >
            <MenuIcon open={menuOpen} />
          </button>
          <span className={styles.user}>
            <span className={styles.name} title={user.email}>
              {user.name || user.email}
            </span>
            <span className={styles.role}>{t(`roles.${user.role}`)}</span>
          </span>
          <button type="button" className={styles.button} onClick={() => void onLogout()}>
            {t('shell.logout')}
          </button>
        </header>
        {logoutFailed ? (
          <p role="alert" className={styles.alert}>
            {t('shell.logoutFailed')}
          </p>
        ) : null}
        <main id="main" className={styles.main}>
          <h1 ref={titleRef} tabIndex={-1}>
            {title}
          </h1>
          <Page />
        </main>
      </div>
    </div>
  );
}
