import { OFFLINE_NOTIFY_LIMITS, type OfflineNotifyView } from '@medtablo/shared';
import { useEffect, useId, useState, type FormEvent } from 'react';
import { ApiError } from '../../api/errors.js';
import { getOfflineNotify, saveOfflineNotify } from '../../api/offline-notify.js';
import { useAsync } from '../../app/hooks/useAsync.js';
import { t, tf } from '../../i18n/uk.js';
import schedule from '../schedule/Schedule.module.css';
import { Feedback, type Result } from '../widget/Feedback.js';
import widget from '../widget/Widget.module.css';

const { min, max, default: def } = OFFLINE_NOTIFY_LIMITS.thresholdMin;
const range = { min, max, def };

/** "Сповіщення" (КК-5, ADR 0046): mail about screens that went offline; administrator only. */
export default function OfflineNotifyTab() {
  const state = useAsync(getOfflineNotify, []);
  const [enabled, setEnabled] = useState(false);
  const [minutes, setMinutes] = useState(String(def));
  const [chosen, setChosen] = useState<string[]>([]);
  const [result, setResult] = useState<Result>(null);
  const [busy, setBusy] = useState(false);
  const id = useId();
  const data: OfflineNotifyView | null = state.data ?? null;

  // The form follows what the server holds, after the first load and after every save.
  useEffect(() => {
    if (!data) return;
    setEnabled(data.settings.enabled);
    setMinutes(String(data.settings.thresholdMin));
    setChosen(data.settings.recipientIds);
  }, [data]);

  if (state.error && !data) {
    return (
      <div role="alert" className={schedule.alert}>
        <p>
          {t('offlineNotify.loadError')}: {state.error}
        </p>
        <button type="button" className={schedule.btn} onClick={state.reload}>
          {t('appearance.retry')}
        </button>
      </div>
    );
  }
  if (!data) {
    return (
      <p role="status" className={schedule.muted}>
        {t('offlineNotify.loading')}
      </p>
    );
  }

  const toggle = (userId: string, on: boolean) =>
    setChosen((cur) => (on ? [...cur, userId] : cur.filter((x) => x !== userId)));

  async function save(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const n = Number(minutes);
    if (!/^\d+$/.test(minutes.trim()) || n < min || n > max) {
      setResult({ ok: false, text: tf('offlineNotify.thresholdInvalid', range) });
      return;
    }
    if (chosen.length > OFFLINE_NOTIFY_LIMITS.recipients) {
      setResult({
        ok: false,
        text: tf('offlineNotify.recipientsLimit', { max: OFFLINE_NOTIFY_LIMITS.recipients }),
      });
      return;
    }
    setBusy(true);
    setResult(null);
    try {
      await saveOfflineNotify({ enabled, thresholdMin: n, recipientIds: chosen });
      await state.reload();
      setResult({ ok: true, text: t('offlineNotify.saved') });
    } catch (err) {
      setResult({ ok: false, text: err instanceof ApiError ? err.message : t('common.error') });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <p className={schedule.muted}>{t('offlineNotify.intro')}</p>
      {data.mailConfigured ? null : (
        <p role="note" className={schedule.alert}>
          {t('offlineNotify.noMail')}
        </p>
      )}
      <form className={widget.form} onSubmit={(e) => void save(e)} noValidate>
        <section className={schedule.panel}>
          <div className={widget.check}>
            <input
              id={`${id}-on`}
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
            />
            <label htmlFor={`${id}-on`}>{t('offlineNotify.enabled')}</label>
          </div>
          <div className={widget.field}>
            <label htmlFor={`${id}-min`}>{t('offlineNotify.threshold')}</label>
            <input
              id={`${id}-min`}
              inputMode="numeric"
              value={minutes}
              aria-describedby={`${id}-min-hint`}
              onChange={(e) => setMinutes(e.target.value)}
            />
            <small id={`${id}-min-hint`} className={schedule.muted}>
              {tf('offlineNotify.thresholdHint', range)}
            </small>
          </div>
        </section>
        <fieldset className={schedule.panel}>
          <legend>{t('offlineNotify.recipientsTitle')}</legend>
          <p className={schedule.muted}>
            {tf('offlineNotify.recipientsHint', { max: OFFLINE_NOTIFY_LIMITS.recipients })}
          </p>
          {data.candidates.length === 0 ? (
            <p className={schedule.muted}>{t('offlineNotify.noCandidates')}</p>
          ) : (
            data.candidates.map((c) => (
              <div key={c.id} className={widget.check}>
                <input
                  id={`${id}-u-${c.id}`}
                  type="checkbox"
                  checked={chosen.includes(c.id)}
                  onChange={(e) => toggle(c.id, e.target.checked)}
                />
                <label htmlFor={`${id}-u-${c.id}`}>
                  {c.name ? `${c.name} (${c.login})` : c.login}
                  {', '}
                  {t(`offlineNotify.roles.${c.role}`)}
                </label>
              </div>
            ))
          )}
        </fieldset>
        <p className={schedule.muted}>{t('offlineNotify.telegram')}</p>
        <div>
          <button type="submit" className={schedule.primary} disabled={busy}>
            {t('offlineNotify.save')}
          </button>
        </div>
        <Feedback result={result} />
      </form>
    </>
  );
}
