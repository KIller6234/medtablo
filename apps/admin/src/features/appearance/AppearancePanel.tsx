import { THEME_IDS, type Appearance, type ThemeId, appearanceUpdateSchema } from '@medtablo/shared';
import { useEffect, useId, useState, type FormEvent } from 'react';
import { ApiError } from '../../api/errors.js';
import { getAppearance, saveAppearance } from '../../api/appearance.js';
import { useAnnouncer } from '../../app/hooks/useAnnouncer.js';
import { useAsync } from '../../app/hooks/useAsync.js';
import { t, type MessageKey } from '../../i18n/uk.js';
import schedule from '../schedule/Schedule.module.css';
import styles from './Appearance.module.css';
import { Preview } from './Preview.js';

const LABEL: Record<ThemeId, MessageKey> = {
  blue: 'appearance.themeBlue',
  green: 'appearance.themeGreen',
  contrast: 'appearance.themeContrast',
};
const HINT: Record<ThemeId, MessageKey> = {
  blue: 'appearance.themeBlueHint',
  green: 'appearance.themeGreenHint',
  contrast: 'appearance.themeContrastHint',
};

/** "Вигляд" tab (task 3.3): theme + large letters for the whole organization. */
export function AppearancePanel({ canEdit }: { canEdit: boolean }) {
  const state = useAsync((signal) => getAppearance(signal), []);
  const { message, announce } = useAnnouncer();
  const [draft, setDraft] = useState<Appearance | null>(null);
  const [saved, setSaved] = useState<Appearance | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const groupName = useId();
  const hintId = useId();
  const unchangedId = useId();
  const previewId = useId();

  useEffect(() => {
    if (state.data) {
      setSaved(state.data);
      setDraft((d) => d ?? state.data ?? null);
    }
  }, [state.data]);

  if (state.error && !state.data) {
    return (
      <div className={schedule.panel}>
        <div role="alert" className={schedule.alert}>
          <p>
            {t('appearance.loadError')}: {state.error}
          </p>
          <button type="button" className={schedule.btn} onClick={state.reload}>
            {t('appearance.retry')}
          </button>
        </div>
      </div>
    );
  }
  if (!draft || !saved) {
    return (
      <div className={schedule.panel}>
        <p role="status" className={schedule.muted}>
          {t('appearance.loading')}
        </p>
      </div>
    );
  }

  if (!canEdit) {
    const text = `${t('appearance.currentTheme')}: ${t(LABEL[saved.theme])}, ${t('appearance.currentLarge')}: ${saved.largeText ? t('appearance.yes') : t('appearance.no')}`;
    return (
      <div className={schedule.panel}>
        <p className={schedule.muted}>{t('appearance.intro')}</p>
        <p className={schedule.muted} role="note">
          {t('appearance.readOnly')}
        </p>
        <p className={styles.current} data-current>
          <span className="sr-only">{t('appearance.currentLook')}: </span>
          {text}
        </p>
        <Preview theme={saved.theme} largeText={saved.largeText} />
      </div>
    );
  }

  const dirty = draft.theme !== saved.theme || draft.largeText !== saved.largeText;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!canEdit || busy || !draft || !dirty) return;
    const body = appearanceUpdateSchema.parse(draft);
    setBusy(true);
    setError(null);
    try {
      const next = await saveAppearance(body);
      setSaved(next);
      setDraft(next);
      announce(t('appearance.saved'));
    } catch (err) {
      setError(
        `${t('appearance.saveError')}: ${err instanceof ApiError ? err.message : t('common.error')}`,
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className={`${schedule.panel} ${styles.form}`}
      onSubmit={(e) => void submit(e)}
      noValidate
    >
      <p className={schedule.muted}>{t('appearance.intro')}</p>

      <fieldset className={styles.fieldset}>
        <legend className={styles.legend}>{t('appearance.themeLegend')}</legend>
        <div className={styles.themes}>
          {THEME_IDS.map((id) => (
            <label key={id} className={`${styles.card} ${draft.theme === id ? styles.cardOn : ''}`}>
              <input
                type="radio"
                name={groupName}
                value={id}
                checked={draft.theme === id}
                className={styles.radio}
                onChange={() => setDraft({ ...draft, theme: id })}
              />
              <span className={styles.cardTitle}>{t(LABEL[id])}</span>
              <span className={styles.cardHint}>{t(HINT[id])}</span>
              <Preview theme={id} largeText={draft.largeText} small />
            </label>
          ))}
        </div>
      </fieldset>

      <div className={styles.large}>
        <label className={styles.check}>
          <input
            type="checkbox"
            checked={draft.largeText}
            aria-describedby={hintId}
            onChange={(e) => setDraft({ ...draft, largeText: e.target.checked })}
          />
          <span>{t('appearance.largeLabel')}</span>
        </label>
        <p id={hintId} className={schedule.muted}>
          {t('appearance.largeHint')}
        </p>
      </div>

      <div className={styles.previewBox} role="group" aria-labelledby={previewId}>
        <h2 id={previewId} className="sr-only">
          {t('appearance.previewLabel')}. {t('appearance.previewDesc')}
        </h2>
        <Preview theme={draft.theme} largeText={draft.largeText} />
      </div>

      <div className={styles.actions}>
        <button
          type="submit"
          className={schedule.primary}
          aria-disabled={!dirty || busy}
          aria-describedby={!dirty && !busy ? unchangedId : undefined}
          data-save
        >
          {busy ? t('appearance.saving') : t('appearance.save')}
        </button>
        {!dirty && !busy ? (
          <span id={unchangedId} className={schedule.muted}>
            {t('appearance.unchanged')}
          </span>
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
    </form>
  );
}
