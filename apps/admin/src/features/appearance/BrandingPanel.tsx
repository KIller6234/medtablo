import { ORGANIZATION_LIMITS } from '@medtablo/shared';
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { getBranding, saveBranding, type Branding } from '../../api/branding.js';
import { ApiError } from '../../api/errors.js';
import { useAnnouncer } from '../../app/hooks/useAnnouncer.js';
import { useAsync } from '../../app/hooks/useAsync.js';
import { t } from '../../i18n/uk.js';
import { textOn } from '../../lib/contrast.js';
import schedule from '../schedule/Schedule.module.css';
import styles from './Appearance.module.css';

const HEX_RE = /^#[0-9a-fA-F]{6}$/;

interface Draft {
  displayName: string;
  brandColor: string;
}
const draftOf = (b: Branding): Draft => ({
  displayName: b.displayName ?? '',
  brandColor: b.brandColor ?? '',
});

/** Name and colour of the clinic's sign-in page (СА-17): the owner edits, others read. */
export function BrandingPanel({ canEdit }: { canEdit: boolean }) {
  const state = useAsync((signal) => getBranding(signal), []);
  const { message, announce } = useAnnouncer();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [colorError, setColorError] = useState(false);
  const colorRef = useRef<HTMLInputElement>(null);
  const id = useId();

  useEffect(() => {
    if (state.data) setDraft((d) => d ?? draftOf(state.data!));
  }, [state.data]);

  const panel = (children: ReactNode) => (
    <section className={`${schedule.panel} ${styles.org}`} aria-labelledby={id}>
      <h2 id={id}>{t('branding.title')}</h2>
      {children}
    </section>
  );

  if (state.error && !state.data) {
    return panel(
      <div role="alert" className={schedule.alert}>
        <p>
          {t('branding.loadError')}: {state.error}
        </p>
        <button type="button" className={schedule.btn} onClick={() => void state.reload()}>
          {t('appearance.retry')}
        </button>
      </div>,
    );
  }
  if (!state.data || !draft) {
    return panel(
      <p role="status" className={schedule.muted}>
        {t('branding.loading')}
      </p>,
    );
  }

  if (!canEdit) {
    return panel(
      <>
        <p className={schedule.muted} role="note">
          {t('branding.readOnly')}
        </p>
        <dl className={styles.current}>
          <dt>{t('branding.nameLabel')}</dt>
          <dd>{state.data.displayName ?? t('common.dash')}</dd>
          <dt>{t('branding.colorLabel')}</dt>
          <dd>{state.data.brandColor ?? t('common.dash')}</dd>
        </dl>
      </>,
    );
  }

  const color = draft.brandColor.trim();
  const valid = HEX_RE.test(color);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || !draft) return;
    if (color && !valid) {
      setColorError(true);
      colorRef.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const next = await saveBranding({
        displayName: draft.displayName.trim() || null,
        brandColor: color.toLowerCase() || null,
      });
      state.setData(next);
      setDraft(draftOf(next));
      announce(t('branding.saved'));
    } catch (err) {
      setError(
        `${t('appearance.saveError')}: ${err instanceof ApiError ? err.message : t('common.error')}`,
      );
    } finally {
      setBusy(false);
    }
  }

  return panel(
    <form className={styles.orgForm} onSubmit={(e) => void submit(e)} noValidate>
      <p className={schedule.muted}>{t('branding.intro')}</p>
      <div className={schedule.field}>
        <label htmlFor={`${id}-name`}>{t('branding.nameLabel')}</label>
        <input
          id={`${id}-name`}
          type="text"
          value={draft.displayName}
          maxLength={ORGANIZATION_LIMITS.name}
          aria-describedby={`${id}-name-hint`}
          onChange={(e) => setDraft({ ...draft, displayName: e.target.value })}
        />
        <span id={`${id}-name-hint`} className={schedule.muted}>
          {t('branding.nameHint')}
        </span>
      </div>
      <div className={schedule.field}>
        <label htmlFor={`${id}-color`}>{t('branding.colorLabel')}</label>
        <input
          id={`${id}-color`}
          ref={colorRef}
          type="text"
          value={draft.brandColor}
          maxLength={7}
          spellCheck={false}
          aria-invalid={colorError ? 'true' : undefined}
          aria-describedby={`${id}-color-hint`}
          onChange={(e) => {
            setColorError(false);
            setDraft({ ...draft, brandColor: e.target.value });
          }}
        />
        <span id={`${id}-color-hint`} className={colorError ? schedule.fieldError : schedule.muted}>
          {colorError ? t('branding.colorInvalid') : t('branding.colorHint')}
        </span>
      </div>
      <div className={styles.actions}>
        <label>
          {t('branding.colorPicker')}{' '}
          <input
            type="color"
            value={valid ? color.toLowerCase() : '#0b4f8a'}
            onChange={(e) => {
              setColorError(false);
              setDraft({ ...draft, brandColor: e.target.value });
            }}
          />
        </label>
        {valid ? (
          <span
            className={schedule.btn}
            style={{ background: color, color: textOn(color.toLowerCase()) }}
          >
            {t('branding.sample')}
          </span>
        ) : null}
      </div>
      <div className={styles.actions}>
        <button type="submit" className={schedule.primary} aria-disabled={busy}>
          {busy ? t('appearance.saving') : t('branding.save')}
        </button>
      </div>
      <p role="status" className={message ? schedule.status : 'sr-only'}>
        {message}
      </p>
      {error ? (
        <p role="alert" className={schedule.error}>
          {error}
        </p>
      ) : null}
    </form>,
  );
}
