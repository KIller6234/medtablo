import { ALERT_OBLASTS, alertSettingsSchema, type AlertSettingsView } from '@medtablo/shared';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { getAlertSettings, saveAlertSettings } from '../../api/alerts.js';
import { ApiError } from '../../api/errors.js';
import { useAnnouncer } from '../../app/hooks/useAnnouncer.js';
import { useAsync } from '../../app/hooks/useAsync.js';
import { t } from '../../i18n/uk.js';
import schedule from '../schedule/Schedule.module.css';
import styles from './Alerts.module.css';

const same = (a: AlertSettingsView, b: AlertSettingsView) =>
  a.oblast === b.oblast &&
  (a.hromadaUid ?? '') === (b.hromadaUid ?? '') &&
  a.partialAsYellow === b.partialAsYellow &&
  a.siren === b.siren &&
  a.showMap === b.showMap;

/** Region, hromada, partial-as-yellow and siren (task 6.2). Admin edits; others read. */
export function AlertSettingsForm({
  canEdit,
  onSaved,
}: {
  canEdit: boolean;
  onSaved?: () => void;
}) {
  const state = useAsync((signal) => getAlertSettings(signal), []);
  const { message, announce } = useAnnouncer();
  const [saved, setSaved] = useState<AlertSettingsView | null>(null);
  const [draft, setDraft] = useState<AlertSettingsView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [uidError, setUidError] = useState<string | null>(null);
  const uidRef = useRef<HTMLInputElement>(null);
  const id = useId();
  const mapId = `${id}-map`;
  const oblastHintId = `${id}-oblast-hint`;
  const [oblastId, uidId, uidErrId, uidHintId, partialId, sirenId, unchangedId] = [
    `${id}-oblast`,
    `${id}-uid`,
    `${id}-uid-err`,
    `${id}-uid-hint`,
    `${id}-partial`,
    `${id}-siren`,
    `${id}-unchanged`,
  ];

  useEffect(() => {
    if (state.data) {
      setSaved(state.data);
      setDraft((d) => d ?? state.data ?? null);
    }
  }, [state.data]);

  const heading = <h2 id={`${id}-h`}>{t('alerts.settingsTitle')}</h2>;

  if (state.error && !state.data) {
    return (
      <section className={`${schedule.panel} ${styles.form}`} aria-labelledby={`${id}-h`}>
        {heading}
        <div role="alert" className={schedule.alert}>
          <p>
            {t('alerts.loadError')}: {state.error}
          </p>
          <button type="button" className={schedule.btn} onClick={state.reload}>
            {t('alerts.retry')}
          </button>
        </div>
      </section>
    );
  }
  if (!draft || !saved) {
    return (
      <section className={`${schedule.panel} ${styles.form}`} aria-labelledby={`${id}-h`}>
        {heading}
        <p role="status" className={schedule.muted}>
          {t('alerts.loading')}
        </p>
      </section>
    );
  }

  const dirty = !same(draft, saved);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!canEdit || busy || !draft || !dirty) return;
    const parsed = alertSettingsSchema.safeParse({
      ...draft,
      hromadaUid: (draft.hromadaUid ?? '').trim(),
    });
    if (!parsed.success) {
      setUidError(t('alerts.hromadaInvalid'));
      uidRef.current?.focus();
      return;
    }
    setUidError(null);
    setBusy(true);
    setError(null);
    try {
      const next = await saveAlertSettings({
        ...parsed.data,
        hromadaUid: parsed.data.hromadaUid,
      });
      setSaved(next);
      setDraft(next);
      announce(t('alerts.saved'));
      onSaved?.();
    } catch (err) {
      if (
        err instanceof ApiError &&
        (err.code === 'hromada_limit' || err.code === 'hromada_rate_limit')
      ) {
        // About the uid field: show it there and move focus to it.
        setUidError(err.message);
        uidRef.current?.focus();
        return;
      }
      setError(
        `${t('alerts.saveError')}: ${err instanceof ApiError ? err.message : t('common.error')}`,
      );
    } finally {
      setBusy(false);
    }
  }

  const readOnly = !canEdit;
  return (
    <form
      className={`${schedule.panel} ${styles.form}`}
      aria-labelledby={`${id}-h`}
      onSubmit={(e) => void submit(e)}
      noValidate
    >
      {heading}
      <p className={schedule.muted}>{t('alerts.intro')}</p>
      {readOnly ? (
        <p className={schedule.muted} role="note">
          {t('alerts.readOnly')}
        </p>
      ) : null}

      <div className={`${schedule.field} ${styles.wide}`}>
        <label htmlFor={oblastId}>{t('alerts.oblastLabel')}</label>
        <select
          id={oblastId}
          value={draft.oblast === null ? '' : String(draft.oblast)}
          disabled={readOnly}
          aria-describedby={oblastHintId}
          onChange={(e) =>
            setDraft({ ...draft, oblast: e.target.value === '' ? null : Number(e.target.value) })
          }
        >
          <option value="">{t('alerts.oblastNone')}</option>
          {ALERT_OBLASTS.map((name, i) => (
            <option key={name} value={String(i)}>
              {name}
            </option>
          ))}
        </select>
        <p id={oblastHintId} className={styles.hint}>
          {t('alerts.oblastHint')}
        </p>
      </div>

      <div className={`${schedule.field} ${styles.wide}`}>
        <label htmlFor={uidId}>{t('alerts.hromadaLabel')}</label>
        <input
          id={uidId}
          ref={uidRef}
          type="text"
          inputMode="numeric"
          maxLength={8}
          autoComplete="off"
          value={draft.hromadaUid ?? ''}
          readOnly={readOnly}
          aria-invalid={uidError ? 'true' : undefined}
          aria-describedby={uidError ? `${uidHintId} ${uidErrId}` : uidHintId}
          onChange={(e) => {
            setUidError(null);
            setDraft({ ...draft, hromadaUid: e.target.value });
          }}
        />
        <p id={uidHintId} className={styles.hint}>
          {t('alerts.hromadaHint')}
        </p>
        {uidError ? (
          <p id={uidErrId} role="alert" className={schedule.fieldError}>
            {uidError}
          </p>
        ) : null}
      </div>

      <div>
        <label className={styles.check}>
          <input
            type="checkbox"
            checked={draft.partialAsYellow}
            disabled={readOnly}
            aria-describedby={partialId}
            onChange={(e) => setDraft({ ...draft, partialAsYellow: e.target.checked })}
          />
          <span>{t('alerts.partialLabel')}</span>
        </label>
        <p id={partialId} className={styles.hint}>
          {t('alerts.partialHint')}
        </p>
      </div>

      <div>
        <label className={styles.check}>
          <input
            type="checkbox"
            checked={draft.siren}
            disabled={readOnly}
            aria-describedby={sirenId}
            onChange={(e) => setDraft({ ...draft, siren: e.target.checked })}
          />
          <span>{t('alerts.sirenLabel')}</span>
        </label>
        <p id={sirenId} className={styles.hint}>
          {t('alerts.sirenHint')}
        </p>
      </div>

      <div>
        <label className={styles.check}>
          <input
            type="checkbox"
            checked={draft.showMap}
            disabled={readOnly}
            aria-describedby={mapId}
            onChange={(e) => setDraft({ ...draft, showMap: e.target.checked })}
          />
          <span>{t('alerts.mapLabel')}</span>
        </label>
        <p id={mapId} className={styles.hint}>
          {t('alerts.mapHint')}
        </p>
      </div>

      {canEdit ? (
        <div className={styles.actions}>
          <button
            type="submit"
            className={schedule.primary}
            aria-disabled={!dirty || busy}
            aria-describedby={!dirty && !busy ? unchangedId : undefined}
          >
            {busy ? t('alerts.saving') : t('alerts.save')}
          </button>
          {!dirty && !busy ? (
            <span id={unchangedId} className={schedule.muted}>
              {t('alerts.unchanged')}
            </span>
          ) : null}
        </div>
      ) : null}
      <p role="status" className={message ? schedule.status : 'sr-only'}>
        {message}
      </p>
      {error ? (
        <p role="alert" className={schedule.error}>
          {error}
        </p>
      ) : null}
    </form>
  );
}
