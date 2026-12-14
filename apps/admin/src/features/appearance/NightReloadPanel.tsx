import { useEffect, useId, useState } from 'react';
import { getLangRotation, saveLangRotation } from '../../api/langRotation.js';
import { ApiError } from '../../api/errors.js';
import { useAnnouncer } from '../../app/hooks/useAnnouncer.js';
import { t } from '../../i18n/uk.js';
import schedule from '../schedule/Schedule.module.css';
import styles from './Appearance.module.css';

/**
 * Nightly board reload (R1.8b): one switch, saved at once. It sends only `{ nightReload }`, so a
 * stale copy of the language rotation can never overwrite someone else's change. On by default.
 */
export function NightReloadPanel({ canEdit }: { canEdit: boolean }) {
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { message, announce } = useAnnouncer();
  const hintId = useId();

  useEffect(() => {
    const ctrl = new AbortController();
    getLangRotation(ctrl.signal).then(
      (v) => setOn(v.nightReload),
      (err: unknown) => {
        if (!ctrl.signal.aborted)
          setError(
            `${t('appearance.nightLoadError')}: ${err instanceof ApiError ? err.message : t('common.error')}`,
          );
      },
    );
    return () => ctrl.abort();
  }, []);

  async function change(next: boolean) {
    if (!canEdit || busy) return;
    setBusy(true);
    setError(null);
    try {
      const v = await saveLangRotation({ nightReload: next });
      setOn(v.nightReload);
      announce(
        `${t('appearance.nightSaved')} ${v.nightReload ? t('appearance.nightOn') : t('appearance.nightOff')}.`,
      );
    } catch (err) {
      setError(
        `${t('appearance.saveError')}: ${err instanceof ApiError ? err.message : t('common.error')}`,
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={schedule.panel}>
      <div className={styles.large}>
        <label className={styles.check}>
          <input
            type="checkbox"
            checked={on ?? true}
            disabled={!canEdit || on === null}
            aria-busy={busy}
            aria-describedby={hintId}
            onChange={(e) => void change(e.target.checked)}
          />
          <span>{t('appearance.nightLabel')}</span>
        </label>
        <p id={hintId} className={schedule.muted}>
          {t('appearance.nightHint')}
        </p>
        {!canEdit ? (
          <p className={schedule.muted} role="note">
            {t('appearance.nightReadOnly')}
          </p>
        ) : null}
      </div>
      <p role="status" className={message ? schedule.status : 'sr-only'}>
        {message}
      </p>
      {error ? (
        <p role="alert" className={schedule.error}>
          {error}
        </p>
      ) : null}
    </div>
  );
}
