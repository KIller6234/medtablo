import type { AlertStatusView } from '@medtablo/shared';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { getAlertStatus, postAlertTest } from '../../api/alerts.js';
import { ApiError } from '../../api/errors.js';
import { useAnnouncer } from '../../app/hooks/useAnnouncer.js';
import { t } from '../../i18n/uk.js';
import { ConfirmDialog } from '../../ui/ConfirmDialog.js';
import schedule from '../schedule/Schedule.module.css';
import styles from './Alerts.module.css';

type Level = 'yellow' | 'red';
interface Running {
  level: Level;
  /** Deadline in SERVER time (epoch ms). */
  until: number;
  /** A real alert of the same or higher level is on: the test is stored but not shown. */
  hidden: boolean;
}
interface View {
  running: Running | null;
  /** A real alert is on right now (the confirmation warns about it). */
  realLevel: Level | null;
  /** `false` for an account limited to branches (КК-6). */
  canStart: boolean;
  /** Server clock minus this browser's clock at the time of the answer. */
  offset: number;
}

const REFRESH_GAP_MS = 5_000;

const clock = (ms: number): string => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

function toView(s: AlertStatusView): View {
  const serverNow = s.serverTime ? Date.parse(s.serverTime) : Date.now();
  const offset = serverNow - Date.now();
  const until = s.testActiveUntil ? Date.parse(s.testActiveUntil) : NaN;
  const testLevel = s.testLevel ?? (s.source === 'test' && s.level !== 'none' ? s.level : null);
  const armed = Number.isFinite(until) && until > serverNow && testLevel !== null;
  return {
    offset,
    canStart: s.testStartAllowed !== false,
    realLevel: s.source === 'api' && s.level !== 'none' ? s.level : null,
    running: armed ? { level: testLevel, until, hidden: s.source !== 'test' } : null,
  };
}

/**
 * "Тест тривоги" (task 6.6): yellow / red / clear for ALL boards of the institution. Starting asks
 * for a confirmation (the whole building will see it). The server ends a test by itself, so the
 * remaining time is shown, measured against the SERVER clock (an admin PC with a wrong clock must
 * not see a test end at once). A test armed under a real alert of the same or higher level is
 * stored by the server: the panel says so and keeps «Відбій» available. Admin and editor (locked
 * for the viewer; the server enforces it).
 */
export function AlertTestPanel({ canEdit }: { canEdit: boolean }) {
  const [view, setView] = useState<View>({
    running: null,
    realLevel: null,
    offset: 0,
    canStart: true,
  });
  const [ask, setAsk] = useState<Level | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [, force] = useState(0);
  const { message, announce } = useAnnouncer();
  const id = useId();
  const lastRefresh = useRef(0);
  const endAnnounced = useRef(false);

  const refresh = useCallback(async (): Promise<View | null> => {
    lastRefresh.current = Date.now();
    try {
      const v = toView(await getAlertStatus());
      setView(v);
      if (v.running) endAnnounced.current = false;
      return v;
    } catch {
      setError(t('alertTest.statusError'));
      return null;
    }
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  const running = view.running;
  const remaining = running ? running.until - (Date.now() + view.offset) : 0;

  // One tick a second for the countdown. At the deadline: say it once, then read the truth from the
  // server, at most every few seconds (never a request loop).
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => {
      force((n) => n + 1);
      if (running.until - (Date.now() + view.offset) > 0) return;
      setView((v) => ({ ...v, running: null }));
      if (!endAnnounced.current) {
        endAnnounced.current = true;
        announce(t('alertTest.expired'));
      }
      if (Date.now() - lastRefresh.current >= REFRESH_GAP_MS) void refresh();
    }, 1000);
    return () => clearInterval(timer);
  }, [running, view.offset, announce, refresh]);

  async function send(mode: 'yellow' | 'red' | 'off') {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await postAlertTest({ mode });
      endAnnounced.current = false;
      await refresh();
      announce(
        mode === 'off'
          ? t('alertTest.stopped')
          : t(mode === 'red' ? 'alertTest.startedRed' : 'alertTest.startedYellow'),
      );
      setAsk(null);
    } catch (err) {
      setError(
        `${t('alertTest.error')}: ${err instanceof ApiError ? err.message : t('common.error')}`,
      );
    } finally {
      setBusy(false);
    }
  }

  const locked = !canEdit;
  const startLocked = locked || !view.canStart;
  const stateText = running
    ? running.hidden
      ? `${t('alertTest.armedHidden')} ${t('alertTest.remaining')}: ${clock(remaining)}`
      : `${t(running.level === 'red' ? 'alertTest.runningRed' : 'alertTest.runningYellow')} ${t('alertTest.remaining')}: ${clock(remaining)}`
    : t('alertTest.idle');

  return (
    <section className={`${schedule.panel} ${styles.statusBox}`} aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`}>{t('alertTest.title')}</h2>
      <p className={schedule.muted}>{t('alertTest.intro')}</p>
      {locked ? (
        <p className={schedule.muted} role="note">
          {t('alertTest.readOnly')}
        </p>
      ) : null}
      {!locked && !view.canStart ? (
        <p className={schedule.muted} role="note">
          {t('alertTest.branchLimited')}
        </p>
      ) : null}
      <p
        className={running ? styles.stateBad : styles.stateOk}
        data-test-state={running ? (running.hidden ? 'hidden' : running.level) : 'off'}
      >
        {stateText}
      </p>
      <div className={styles.actions}>
        <button
          type="button"
          className={schedule.btn}
          disabled={startLocked}
          aria-disabled={busy}
          onClick={() => {
            if (busy) return;
            void refresh();
            setAsk('yellow');
          }}
        >
          {t('alertTest.yellow')}
        </button>
        <button
          type="button"
          className={schedule.btn}
          disabled={startLocked}
          aria-disabled={busy}
          onClick={() => {
            if (busy) return;
            void refresh();
            setAsk('red');
          }}
        >
          {t('alertTest.red')}
        </button>
        <button
          type="button"
          className={schedule.primary}
          disabled={locked}
          // Not `disabled` while idle: «Відбій» has the focus when the test ends under it.
          aria-disabled={busy || !running}
          onClick={() => {
            if (running) void send('off');
          }}
        >
          {t('alertTest.off')}
        </button>
      </div>
      <p role="status" className={message ? schedule.status : 'sr-only'}>
        {message}
      </p>
      {error && !ask ? (
        <p role="alert" className={schedule.error}>
          {error}
        </p>
      ) : null}
      {ask ? (
        <ConfirmDialog
          title={t('alertTest.confirmTitle')}
          text={`${t(ask === 'red' ? 'alertTest.confirmRed' : 'alertTest.confirmYellow')} ${t('alertTest.confirmText')}`}
          warning={
            view.realLevel
              ? `${t('alertTest.realRunning')} ${t('alertTest.confirmWarning')}`
              : t('alertTest.confirmWarning')
          }
          confirmLabel={t('alertTest.confirmYes')}
          error={error}
          busy={busy}
          onConfirm={() => void send(ask)}
          onCancel={() => {
            setAsk(null);
            setError(null);
          }}
        />
      ) : null}
    </section>
  );
}
