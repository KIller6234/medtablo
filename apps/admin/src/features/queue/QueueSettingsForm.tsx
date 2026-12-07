import {
  queueSettingsWriteSchema,
  type QueueSettingsView,
  type QueueSettingsWrite,
} from '@medtablo/shared';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { getQueueSettings, saveQueueSettings } from '../../api/queue.js';
import { ApiError } from '../../api/errors.js';
import { useAnnouncer } from '../../app/hooks/useAnnouncer.js';
import { useAsync } from '../../app/hooks/useAsync.js';
import { t, type MessageKey } from '../../i18n/uk.js';
import alerts from '../alerts/Alerts.module.css';
import schedule from '../schedule/Schedule.module.css';

type Draft = Omit<QueueSettingsView, 'keySet'> & { intervalText: string };
type FieldName = 'url' | 'apiKey' | 'intervalSec' | 'listField' | 'ticketField' | 'cabinetField';

const toDraft = (s: QueueSettingsView): Draft => ({
  enabled: s.enabled,
  url: s.url,
  intervalSec: s.intervalSec,
  intervalText: String(s.intervalSec),
  listField: s.listField,
  ticketField: s.ticketField,
  cabinetField: s.cabinetField,
});

/** Which message a failed field gets; the server's own wording is used only for the address. */
function fieldMessage(field: FieldName, message: string): string {
  const keys: Record<FieldName, MessageKey> = {
    url: 'queue.urlInvalid',
    apiKey: 'queue.keyInvalid',
    intervalSec: 'queue.intervalInvalid',
    listField: 'queue.pathInvalid',
    ticketField: message.includes('обов') ? 'queue.pathRequired' : 'queue.pathInvalid',
    cabinetField: message.includes('обов') ? 'queue.pathRequired' : 'queue.pathInvalid',
  };
  return t(keys[field]);
}

/** Address, key, interval and field names of the queue system (task 7.1). Admin edits; others read. */
export function QueueSettingsForm({
  canEdit,
  onSaved,
  onDirtyChange,
}: {
  canEdit: boolean;
  onSaved?: () => void;
  /** Reports whether the form holds changes that are not saved yet. */
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const state = useAsync((signal) => getQueueSettings(signal), []);
  const { message, announce } = useAnnouncer();
  const [saved, setSaved] = useState<QueueSettingsView | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [newKey, setNewKey] = useState('');
  const [clearKey, setClearKey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<FieldName, string>>>({});
  const refs = {
    url: useRef<HTMLInputElement>(null),
    apiKey: useRef<HTMLInputElement>(null),
    intervalSec: useRef<HTMLInputElement>(null),
    listField: useRef<HTMLInputElement>(null),
    ticketField: useRef<HTMLInputElement>(null),
    cabinetField: useRef<HTMLInputElement>(null),
  };
  const id = useId();
  const ids = (name: string) => `${id}-${name}`;

  useEffect(() => {
    if (state.data) {
      setSaved(state.data);
      setDraft((d) => d ?? toDraft(state.data!));
    }
  }, [state.data]);

  const isDirty =
    draft !== null &&
    saved !== null &&
    (draft.enabled !== saved.enabled ||
      draft.url !== saved.url ||
      draft.intervalText !== String(saved.intervalSec) ||
      draft.listField !== saved.listField ||
      draft.ticketField !== saved.ticketField ||
      draft.cabinetField !== saved.cabinetField ||
      newKey !== '' ||
      clearKey);
  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  const heading = <h2 id={ids('h')}>{t('queue.settingsTitle')}</h2>;
  if (state.error && !state.data) {
    return (
      <section className={`${schedule.panel} ${alerts.form}`} aria-labelledby={ids('h')}>
        {heading}
        <div role="alert" className={schedule.alert}>
          <p>
            {t('queue.loadError')}: {state.error}
          </p>
          <button type="button" className={schedule.btn} onClick={state.reload}>
            {t('queue.retry')}
          </button>
        </div>
      </section>
    );
  }
  if (!draft || !saved) {
    return (
      <section className={`${schedule.panel} ${alerts.form}`} aria-labelledby={ids('h')}>
        {heading}
        <p role="status" className={schedule.muted}>
          {t('queue.loading')}
        </p>
      </section>
    );
  }

  const base = toDraft(saved);
  const dirty =
    draft.enabled !== base.enabled ||
    draft.url !== base.url ||
    draft.intervalText !== base.intervalText ||
    draft.listField !== base.listField ||
    draft.ticketField !== base.ticketField ||
    draft.cabinetField !== base.cabinetField ||
    newKey !== '' ||
    clearKey;
  const readOnly = !canEdit;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!canEdit || busy || !draft || !dirty) return;
    const candidate = {
      enabled: draft.enabled,
      url: draft.url.trim(),
      intervalSec: /^\d{1,3}$/.test(draft.intervalText.trim()) ? Number(draft.intervalText) : NaN,
      listField: draft.listField,
      ticketField: draft.ticketField,
      cabinetField: draft.cabinetField,
      ...(newKey !== '' ? { apiKey: newKey } : {}),
      ...(clearKey ? { clearKey: true } : {}),
    };
    const parsed = queueSettingsWriteSchema.safeParse(candidate);
    if (!parsed.success) {
      const errs: Partial<Record<FieldName, string>> = {};
      for (const issue of parsed.error.issues) {
        const field = String(issue.path[0] ?? 'url') as FieldName;
        if (!(field in refs) || errs[field]) continue;
        errs[field] = fieldMessage(field, issue.message);
      }
      // `clearKey` together with a new key is the only issue without a field of its own.
      setFieldErrors(errs);
      if (Object.keys(errs).length === 0)
        setError(parsed.error.issues[0]?.message ?? t('common.error'));
      const firstField = (Object.keys(refs) as FieldName[]).find((f) => errs[f]);
      if (firstField) refs[firstField].current?.focus();
      return;
    }
    setFieldErrors({});
    setBusy(true);
    setError(null);
    try {
      const next = await saveQueueSettings(parsed.data as QueueSettingsWrite);
      setSaved(next);
      setDraft(toDraft(next));
      setNewKey('');
      setClearKey(false);
      announce(t('queue.saved'));
      onSaved?.();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'queue_url_not_allowed') {
        setFieldErrors({ url: err.message });
        refs.url.current?.focus();
        return;
      }
      if (err instanceof ApiError && err.code === 'queue_key_unavailable') {
        setFieldErrors({ apiKey: err.message });
        refs.apiKey.current?.focus();
        return;
      }
      setError(
        `${t('queue.saveError')}: ${err instanceof ApiError ? err.message : t('common.error')}`,
      );
    } finally {
      setBusy(false);
    }
  }

  const text = (
    name: 'url' | 'listField' | 'ticketField' | 'cabinetField',
    label: string,
    hint: string,
    extra: { wide?: boolean; placeholder?: string } = {},
  ) => (
    <div className={`${schedule.field} ${extra.wide ? '' : alerts.wide}`}>
      <label htmlFor={ids(name)}>{label}</label>
      <input
        id={ids(name)}
        ref={refs[name]}
        type="text"
        autoComplete="off"
        spellCheck={false}
        value={draft[name]}
        readOnly={readOnly}
        {...(extra.placeholder ? { placeholder: extra.placeholder } : {})}
        aria-invalid={fieldErrors[name] ? 'true' : undefined}
        aria-describedby={
          fieldErrors[name] ? `${ids(name)}-hint ${ids(name)}-err` : `${ids(name)}-hint`
        }
        onChange={(e) => {
          setFieldErrors((f) => ({ ...f, [name]: undefined }));
          setDraft({ ...draft, [name]: e.target.value });
        }}
      />
      <p id={`${ids(name)}-hint`} className={alerts.hint}>
        {hint}
      </p>
      {fieldErrors[name] ? (
        <p id={`${ids(name)}-err`} role="alert" className={schedule.fieldError}>
          {fieldErrors[name]}
        </p>
      ) : null}
    </div>
  );

  return (
    <form
      className={`${schedule.panel} ${alerts.form}`}
      aria-labelledby={ids('h')}
      onSubmit={(e) => void submit(e)}
      noValidate
    >
      {heading}
      <p className={schedule.muted}>{t('queue.intro')}</p>
      {readOnly ? (
        <p className={schedule.muted} role="note">
          {t('queue.readOnly')}
        </p>
      ) : null}

      <div>
        <label className={alerts.check}>
          <input
            type="checkbox"
            checked={draft.enabled}
            disabled={readOnly}
            onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })}
          />
          <span>{t('queue.enabledLabel')}</span>
        </label>
      </div>

      {text('url', t('queue.urlLabel'), t('queue.urlHint'), {
        wide: true,
        placeholder: 'https://',
      })}

      <div className={`${schedule.field} ${alerts.wide}`}>
        {canEdit ? (
          <label htmlFor={ids('apiKey')}>{t('queue.keyLabel')}</label>
        ) : (
          <span className={alerts.hint}>{t('queue.keyLabel')}</span>
        )}
        <p role="status" className={saved.keySet ? alerts.stateOk : alerts.stateBad}>
          {saved.keySet ? t('queue.keySetNote') : t('queue.keyNotSet')}
        </p>
        {canEdit ? (
          <>
            <input
              id={ids('apiKey')}
              ref={refs.apiKey}
              type="password"
              autoComplete="new-password"
              spellCheck={false}
              value={newKey}
              placeholder={t('queue.keyNew')}
              disabled={clearKey}
              aria-invalid={fieldErrors.apiKey ? 'true' : undefined}
              aria-describedby={
                fieldErrors.apiKey
                  ? `${ids('apiKey')}-hint ${ids('apiKey')}-err`
                  : `${ids('apiKey')}-hint`
              }
              onChange={(e) => {
                setFieldErrors((f) => ({ ...f, apiKey: undefined }));
                setNewKey(e.target.value);
              }}
            />
            {saved.keySet ? (
              <label className={alerts.check}>
                <input
                  type="checkbox"
                  checked={clearKey}
                  onChange={(e) => {
                    setClearKey(e.target.checked);
                    if (e.target.checked) setNewKey('');
                  }}
                />
                <span>{t('queue.keyClear')}</span>
              </label>
            ) : null}
          </>
        ) : null}
        <p id={`${ids('apiKey')}-hint`} className={alerts.hint}>
          {t('queue.keyHint')}
        </p>
        {fieldErrors.apiKey ? (
          <p id={`${ids('apiKey')}-err`} role="alert" className={schedule.fieldError}>
            {fieldErrors.apiKey}
          </p>
        ) : null}
      </div>

      <div className={`${schedule.field} ${alerts.wide}`}>
        <label htmlFor={ids('intervalSec')}>{t('queue.intervalLabel')}</label>
        <input
          id={ids('intervalSec')}
          ref={refs.intervalSec}
          type="text"
          inputMode="numeric"
          maxLength={3}
          autoComplete="off"
          value={draft.intervalText}
          readOnly={readOnly}
          aria-invalid={fieldErrors.intervalSec ? 'true' : undefined}
          aria-describedby={
            fieldErrors.intervalSec
              ? `${ids('intervalSec')}-hint ${ids('intervalSec')}-err`
              : `${ids('intervalSec')}-hint`
          }
          onChange={(e) => {
            setFieldErrors((f) => ({ ...f, intervalSec: undefined }));
            setDraft({ ...draft, intervalText: e.target.value });
          }}
        />
        <p id={`${ids('intervalSec')}-hint`} className={alerts.hint}>
          {t('queue.intervalHint')}
        </p>
        {fieldErrors.intervalSec ? (
          <p id={`${ids('intervalSec')}-err`} role="alert" className={schedule.fieldError}>
            {fieldErrors.intervalSec}
          </p>
        ) : null}
      </div>

      {text('listField', t('queue.listLabel'), t('queue.listHint'))}
      {text('ticketField', t('queue.ticketLabel'), t('queue.pathHint'))}
      {text('cabinetField', t('queue.cabinetLabel'), t('queue.pathHint'))}

      {canEdit ? (
        <div className={alerts.actions}>
          <button
            type="submit"
            className={schedule.primary}
            aria-disabled={!dirty || busy}
            aria-describedby={!dirty && !busy ? ids('unchanged') : undefined}
          >
            {busy ? t('queue.saving') : t('queue.save')}
          </button>
          {!dirty && !busy ? (
            <span id={ids('unchanged')} className={schedule.muted}>
              {t('queue.unchanged')}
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
