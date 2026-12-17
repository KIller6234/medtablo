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
  const { logout, logoutAll } = useAuth();
  const sections = useMemo(() => sectionsFor(user.role), [user.role]);
  const current = useRoute(sections.map((s) => s.id) as [Section['id'], ...Section['id'][]]);
  const active = sections.find((s) => s.id === current)!;
  const titleRef = useRef<HTMLHeadingElement>(null);
  const shown = useRef(current);
  const [logoutFailed, setLogoutFailed] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const drawer = useRef<HTMLElement>(null);
  const column = useRef<HTMLDivElement>(null);
  /** Where the focus goes once the drawer is closed (the column is inert until then). */
  const restoreFocus = useRef<'menu' | 'title' | null>(null);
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

  function closeMenu(focusTo: 'menu' | 'title') {
    restoreFocus.current = focusTo;
    setMenuOpen(false);
  }

  // The drawer is modal: the rest of the page is inert while it is open, so Tab stays inside it.
  useEffect(() => {
    const el = column.current;
    if (el) {
      if (menuOpen) el.setAttribute('inert', '');
      else el.removeAttribute('inert');
    }
    if (menuOpen) {
      drawer.current?.querySelector<HTMLElement>('a')?.focus();
      return;
    }
    const target = restoreFocus.current;
    restoreFocus.current = null;
    if (target === 'menu') menuButton.current?.focus();
    if (target === 'title') titleRef.current?.focus();
  }, [menuOpen]);

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeMenu('menu');
    };
    const wide = window.matchMedia?.('(min-width: 901px)');
    const onWide = () => {
      if (wide?.matches) closeMenu('title');
    };
    document.addEventListener('keydown', onKey);
    wide?.addEventListener('change', onWide);
    return () => {
      document.removeEventListener('keydown', onKey);
      wide?.removeEventListener('change', onWide);
    };
  }, [menuOpen]);

  useEffect(() => {
    document.title = `${title} — ${t('app.documentTitle')}`;
  }, [title]);

  async function onLogout(everywhere = false) {
    setLogoutFailed(false);
    try {
      await (everywhere ? logoutAll() : logout());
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
      <aside id="side-nav" ref={drawer} className={styles.side} data-open={menuOpen}>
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
                  onClick={() => closeMenu('title')}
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
        <div className={styles.backdrop} aria-hidden="true" onClick={() => closeMenu('menu')} />
      ) : null}
      <div ref={column} className={styles.column}>
        <header className={styles.top}>
          <button
            type="button"
            ref={menuButton}
            className={styles.menu}
            aria-expanded={menuOpen}
            aria-controls="side-nav"
            aria-label={t('shell.menu')}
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
          <button type="button" className={styles.button} onClick={() => void onLogout(true)}>
            {t('shell.logoutAll')}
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
