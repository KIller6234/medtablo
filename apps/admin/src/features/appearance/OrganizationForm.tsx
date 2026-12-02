import { ORGANIZATION_LIMITS, organizationProfileUpdateSchema } from '@medtablo/shared';
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { getOrganization, saveOrganization } from '../../api/organization.js';
import { ApiError } from '../../api/errors.js';
import { useAnnouncer } from '../../app/hooks/useAnnouncer.js';
import { useAsync } from '../../app/hooks/useAsync.js';
import { t } from '../../i18n/uk.js';
import schedule from '../schedule/Schedule.module.css';
import styles from './Appearance.module.css';

interface Draft {
  name: string;
  subtitle: string;
}

/** Section with the shared heading; the state variants (loading, error, read-only) reuse it. */
function Panel({ headingId, children }: { headingId: string; children: ReactNode }) {
  return (
    <section className={`${schedule.panel} ${styles.org}`} aria-labelledby={headingId}>
      <h2 id={headingId}>{t('organization.title')}</h2>
      {children}
    </section>
  );
}

/** Name and subtitle of the board header: admin edits, other roles read (the server enforces it). */
export function OrganizationForm({ canEdit }: { canEdit: boolean }) {
  const state = useAsync((signal) => getOrganization(signal), []);
  const { message, announce } = useAnnouncer();
  const [saved, setSaved] = useState<Draft | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const nameId = useId();
  const subId = useId();
  const nameErrId = useId();
  const unchangedId = useId();

  useEffect(() => {
    if (state.data) {
      setSaved(state.data);
      setDraft((d) => d ?? state.data ?? null);
    }
  }, [state.data]);

  if (state.error && !state.data) {
    return (
      <Panel headingId={`${nameId}-h`}>
        <div role="alert" className={schedule.alert}>
          <p>
            {t('organization.loadError')}: {state.error}
          </p>
          <button type="button" className={schedule.btn} onClick={state.reload}>
            {t('appearance.retry')}
          </button>
        </div>
      </Panel>
    );
  }
  if (!draft || !saved) {
    return (
      <Panel headingId={`${nameId}-h`}>
        <p role="status" className={schedule.muted}>
          {t('organization.loading')}
        </p>
      </Panel>
    );
  }

  if (!canEdit) {
    return (
      <Panel headingId={`${nameId}-h`}>
        <p className={schedule.muted} role="note">
          {t('organization.readOnly')}
        </p>
        <dl className={styles.current} data-org-current>
          <dt>{t('organization.nameLabel')}</dt>
          <dd>{saved.name}</dd>
          <dt>{t('organization.subtitleLabel')}</dt>
          <dd>{saved.subtitle || t('common.dash')}</dd>
        </dl>
      </Panel>
    );
  }

  const dirty = draft.name.trim() !== saved.name || draft.subtitle.trim() !== saved.subtitle;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || !draft || !dirty) return;
    const parsed = organizationProfileUpdateSchema.safeParse(draft);
    if (!parsed.success) {
      setNameError(parsed.error.issues[0]?.message ?? t('common.error'));
      nameRef.current?.focus();
      return;
    }
    setNameError(null);
    setBusy(true);
    setError(null);
    try {
      const next = await saveOrganization(parsed.data);
      setSaved(next);
      setDraft(next);
      announce(t('organization.saved'));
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
      className={`${schedule.panel} ${styles.org} ${styles.orgForm}`}
      aria-labelledby={`${nameId}-h`}
      onSubmit={(e) => void submit(e)}
      noValidate
    >
      <h2 id={`${nameId}-h`}>{t('organization.title')}</h2>
      <p className={schedule.muted}>{t('organization.intro')}</p>
      <div className={schedule.field}>
        <label htmlFor={nameId}>{t('organization.nameLabel')}</label>
        <input
          id={nameId}
          ref={nameRef}
          type="text"
          value={draft.name}
          maxLength={ORGANIZATION_LIMITS.name}
          required
          aria-required="true"
          aria-invalid={nameError ? 'true' : undefined}
          aria-describedby={nameError ? nameErrId : undefined}
          autoComplete="organization"
          onChange={(e) => {
            setNameError(null);
            setDraft({ ...draft, name: e.target.value });
          }}
        />
        {nameError ? (
          <span id={nameErrId} className={schedule.fieldError}>
            {nameError}
          </span>
        ) : null}
      </div>
      <div className={schedule.field}>
        <label htmlFor={subId}>{t('organization.subtitleLabel')}</label>
        <input
          id={subId}
          type="text"
          value={draft.subtitle}
          maxLength={ORGANIZATION_LIMITS.subtitle}
          onChange={(e) => setDraft({ ...draft, subtitle: e.target.value })}
        />
      </div>
      <div className={styles.actions}>
        <button
          type="submit"
          className={schedule.primary}
          aria-disabled={!dirty || busy}
          aria-describedby={!dirty && !busy ? unchangedId : undefined}
          data-save-org
        >
          {busy ? t('appearance.saving') : t('organization.save')}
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
