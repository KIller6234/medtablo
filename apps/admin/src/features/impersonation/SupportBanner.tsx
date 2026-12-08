import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { tf, t } from '../../i18n/uk.js';
import { useAuth } from '../../app/AuthProvider.js';
import styles from './Support.module.css';

const TICK_MS = 30_000;
/** Module-level: the refresh unmounts the bar for a moment, so a ref would forget and loop. */
let askedFor: string | null = null;

/** Whole minutes left, rounded up: "1 min" until the very last second. Garbage counts as over. */
export function minutesLeft(expiresAt: string, now: number): number {
  const end = Date.parse(expiresAt);
  if (Number.isNaN(end)) return 0;
  return Math.max(0, Math.ceil((end - now) / 60_000));
}

/**
 * The permanent bar of a support session (a platform user acting as the clinic owner). It sits above
 * the whole cabinet and pushes it down: `--support-bar-h` tells the sticky side menu how tall it is.
 */
export function SupportBanner() {
  const { impersonation, endImpersonation, refresh } = useAuth();
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const bar = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(id);
  }, []);

  // The bar wraps on a narrow screen: keep the sticky menu below it, whatever its height.
  useLayoutEffect(() => {
    const el = bar.current;
    if (!el) return;
    const root = document.documentElement;
    const measure = () => root.style.setProperty('--support-bar-h', `${el.offsetHeight}px`);
    measure();
    window.addEventListener('resize', measure);
    return () => {
      window.removeEventListener('resize', measure);
      root.style.removeProperty('--support-bar-h');
    };
  }, [failed, now]);

  const minutes = impersonation ? minutesLeft(impersonation.expiresAt, now) : -1;
  const expiresAt = impersonation?.expiresAt;
  // Time is up: ask the server once (per expiry time) so the bar goes with the session.
  useEffect(() => {
    if (minutes !== 0 || !expiresAt || askedFor === expiresAt) return;
    askedFor = expiresAt;
    refresh();
  }, [minutes, expiresAt, refresh]);

  if (!impersonation) return null;

  async function end() {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      await endImpersonation();
    } catch {
      setFailed(true);
      setBusy(false);
    }
  }

  return (
    <div ref={bar} role="region" aria-label={t('impersonation.regionLabel')} className={styles.bar}>
      <div role="status" className={styles.text}>
        <strong>
          {tf('impersonation.banner', {
            organization: impersonation.organizationName,
            by: impersonation.by,
          })}
        </strong>
        {/* A countdown read out every half minute would only be noise. */}
        <span aria-live="off" className={styles.left}>
          {minutes > 0 ? tf('impersonation.remaining', { minutes }) : t('impersonation.ending')}
        </span>
        {failed ? <span role="alert">{t('impersonation.endFailed')}</span> : null}
      </div>
      <button
        type="button"
        className={styles.end}
        aria-label={busy ? undefined : t('impersonation.endLabel')}
        aria-disabled={busy || undefined}
        onClick={() => void end()}
      >
        {busy ? t('impersonation.endPending') : t('impersonation.end')}
      </button>
    </div>
  );
}
