import { EmailNotVerifiedNotice } from '../features/auth/EmailNotVerifiedNotice.js';
import { Suspense, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { PublicUser } from '@medtablo/shared';
import { AccessBanner } from '../features/access/AccessBanner.js';
import { AccessProvider, useAccess, useAccessPending } from '../features/access/AccessProvider.js';
import { ProductSwitcher } from '../features/switcher/ProductSwitcher.js';
import { SwitcherProvider, useSwitcher } from '../features/switcher/SwitcherProvider.js';
import { SupportBanner } from '../features/impersonation/SupportBanner.js';
import { ChangePasswordDialog } from '../features/users/ChangePasswordDialog.js';
import { t } from '../i18n/uk.js';
import { useAuth, useImpersonation } from './AuthProvider.js';
import { useAnnouncer } from './hooks/useAnnouncer.js';
import { useRoute } from './router.js';
import { isOptionOff, isProductOff, tabsFor } from './tabs.js';
import { Logo } from '../ui/Logo.js';
import styles from './Shell.module.css';

interface ShellProps {
  user: PublicUser;
  /** After a login the focus would be lost with the removed form: put it on the <h1>. */
  focusTitleOnMount?: boolean;
}

export function Shell(props: ShellProps) {
  return (
    <AccessProvider>
      <SwitcherProvider userId={props.user.id}>
        <ShellView {...props} />
      </SwitcherProvider>
    </AccessProvider>
  );
}

function ShellView({ user, focusTitleOnMount = false }: ShellProps) {
  const { logout } = useAuth();
  const access = useAccess();
  const accessPending = useAccessPending();
  const options = access?.options ?? null;
  const support = useImpersonation() !== null;
  // A new branch is a new set of floors and doctors: the tab is mounted again and loads them.
  const branchKey = useSwitcher()?.info.selected.branchId ?? '';
  const tabs = useMemo(
    () => tabsFor(user.role).filter((tab) => !isProductOff(tab, access)),
    [user.role, access],
  );
  const current = useRoute(tabs.map((tab) => tab.id));
  const active = tabs.find((tab) => tab.id === current) ?? tabs[0];
  // A switched-off option leaves the menu; the address still opens a notice, not a broken tab.
  const navTabs = tabs.filter((tab) => tab.menu !== false && !isOptionOff(tab, options));
  // The tab of a product waits for the access: no request of a tab the clinic may not have.
  const waitingForAccess = accessPending && active?.product !== undefined;
  const optionOff = active ? isOptionOff(active, options) : false;
  const titleRef = useRef<HTMLHeadingElement>(null);
  const menuRef = useRef<HTMLButtonElement>(null);
  const shown = useRef(current);
  const [menuOpen, setMenuOpen] = useState(false);
  const [changingPassword, setChangingPassword] = useState(false);
  const { message, announce } = useAnnouncer();
  const titleId = useId();
  const navId = useId();
  const lockedHintId = useId();
  const title = active ? t(active.labelKey) : '';

  // Only right after a login (the focused form field is gone); on a reload the skip link stays first.
  useEffect(() => {
    if (focusTitleOnMount) titleRef.current?.focus();
  }, [focusTitleOnMount]);

  // Move focus to the tab's <h1> when the tab changes (not on first render, so the skip link stays
  // first). A screen reader then reads the new title; <main> itself is not focusable.
  useEffect(() => {
    setMenuOpen(false);
    // Compare with the tab shown before (not a "first render" flag: StrictMode runs effects twice).
    if (shown.current === current) return;
    shown.current = current;
    titleRef.current?.focus();
  }, [current]);

  useEffect(() => {
    if (title) document.title = `${title} — ${t('shell.documentTitle')}`;
  }, [title]);

  function onSideKeyDown(e: KeyboardEvent) {
    if (e.key === 'Escape' && menuOpen) {
      setMenuOpen(false);
      menuRef.current?.focus();
    }
  }

  if (!active) return null;
  const Active = active.component;

  return (
    <div className={styles.root}>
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
      {/* After the skip link, so that it stays the first stop of Tab. */}
      {support ? <SupportBanner /> : null}
      <div className={styles.shell}>
        <aside className={styles.side} onKeyDown={onSideKeyDown}>
          <div className={styles.head}>
            <div className={styles.logo}>
              <Logo />
              <div className={styles.brand}>
                <strong>{t('app.title')}</strong>
                <span className={styles.muted}>{t('app.subtitle')}</span>
              </div>
            </div>
            <button
              type="button"
              ref={menuRef}
              className={styles.menuBtn}
              aria-expanded={menuOpen}
              aria-controls={navId}
              onClick={() => setMenuOpen((v) => !v)}
            >
              {t('shell.menu')}
            </button>
          </div>
          <nav
            id={navId}
            aria-label={t('shell.navLabel')}
            className={menuOpen ? `${styles.nav} ${styles.open}` : styles.nav}
          >
            <ul className={styles.list}>
              {navTabs.map((tab) => (
                <li key={tab.id}>
                  <a
                    className={styles.link}
                    href={`#/${tab.id}`}
                    onClick={() => setMenuOpen(false)}
                    aria-current={tab.id === current ? 'page' : undefined}
                  >
                    {t(tab.labelKey)}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        </aside>
        <div className={styles.body}>
          <AccessBanner />
          <EmailNotVerifiedNotice />
          <header className={styles.top}>
            <ProductSwitcher />
            <div className={styles.user}>
              <span className={styles.name}>{user.name || user.login}</span>
              <span className={styles.role}>{t(`roles.${user.role}`)}</span>
            </div>
            <button
              type="button"
              className={styles.logout}
              aria-disabled={support || undefined}
              aria-describedby={support ? lockedHintId : undefined}
              onClick={() => {
                if (!support) setChangingPassword(true);
              }}
            >
              {t('users.ownButton')}
            </button>
            {support ? (
              <span id={lockedHintId} className="sr-only">
                {t('impersonation.forbiddenHint')}
              </span>
            ) : null}
            <button type="button" className={styles.logout} onClick={() => void logout()}>
              {t('shell.logout')}
            </button>
          </header>
          <main id="main" aria-labelledby={titleId} className={styles.main}>
            <h1 id={titleId} ref={titleRef} tabIndex={-1} className={styles.title}>
              {title}
            </h1>
            <p role="status" className={message ? styles.notice : 'sr-only'}>
              {message}
            </p>
            <Suspense fallback={<p role="status">{t('shell.loadingTab')}</p>}>
              {waitingForAccess ? (
                <p role="status">{t('shell.loadingTab')}</p>
              ) : optionOff ? (
                <section aria-labelledby={`${titleId}-off`}>
                  <h2 id={`${titleId}-off`}>{t('access.optionOffTitle')}</h2>
                  <p>{t('access.optionOff')}</p>
                </section>
              ) : (
                <Active key={branchKey} />
              )}
            </Suspense>
          </main>
          <footer className={styles.about}>
            <strong>{t('shell.about')}</strong> {t('shell.aboutMap')}{' '}
            <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">
              CC BY 4.0
            </a>
            .
          </footer>
        </div>
        {changingPassword ? (
          <ChangePasswordDialog
            login={user.login}
            onClose={() => setChangingPassword(false)}
            onDone={() => {
              setChangingPassword(false);
              announce(t('users.ownDone'));
            }}
          />
        ) : null}
      </div>
    </div>
  );
}
