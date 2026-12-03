import {
  languageCreateSchema,
  MAX_PLAYER_LANGUAGES,
  type LanguageListItem,
} from '@medtablo/shared';
import { useId, useRef, useState, type FormEvent } from 'react';
import { ApiError } from '../../api/errors.js';
import { createLanguage } from '../../api/languages.js';
import { useFocusTrap } from '../../app/hooks/useFocusTrap.js';
import { t } from '../../i18n/uk.js';
import { lt, ltf } from './messages.js';
import dialog from '../../ui/ConfirmDialog.module.css';
import schedule from '../schedule/Schedule.module.css';
import { describeSaveError } from './saveError.js';
import styles from './Languages.module.css';

const hasUk = (s: string) => /[А-Яа-яІіЇїЄєҐґ]/.test(s);

/** First problem per field of the shared schema, in Ukrainian (a zod default message is replaced). */
export function createProblems(code: string, name: string): { code?: string; name?: string } {
  const parsed = languageCreateSchema.safeParse({ code, name });
  if (parsed.success) return {};
  const out: { code?: string; name?: string } = {};
  for (const issue of parsed.error.issues) {
    const field = issue.path[0];
    if (field !== 'code' && field !== 'name') continue;
    if (out[field]) continue;
    out[field] = hasUk(issue.message)
      ? issue.message
      : lt(field === 'code' ? 'create.badCode' : 'create.badName');
  }
  return out;
}

/** Add a language: code and name, checked with the shared schema before and by the server after. */
export function CreateLanguageDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (item: LanguageListItem) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [errors, setErrors] = useState<{ code?: string; name?: string }>({});
  const [general, setGeneral] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const titleId = useId();
  const codeId = useId();
  const nameId = useId();

  useFocusTrap(ref, {
    initialFocus: codeRef,
    onEscape: () => {
      if (!busy) onClose();
    },
  });

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const found = createProblems(code, name);
    setErrors(found);
    setGeneral(null);
    if (found.code || found.name) {
      (found.code ? codeRef : nameRef).current?.focus();
      return;
    }
    const body = languageCreateSchema.parse({ code, name });
    setBusy(true);
    try {
      onCreated(await createLanguage(body));
    } catch (err) {
      if (err instanceof ApiError && err.code === 'language_exists') {
        setErrors({ code: lt('create.exists') });
        codeRef.current?.focus();
      } else if (err instanceof ApiError && err.code === 'language_limit') {
        setGeneral(ltf('create.limit', { n: MAX_PLAYER_LANGUAGES }));
      } else {
        setGeneral(describeSaveError(err).message);
      }
      setBusy(false);
    }
  }

  return (
    <div className={dialog.overlay}>
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={dialog.dialog}
      >
        <h2 id={titleId} className={dialog.title}>
          {lt('create.title')}
        </h2>
        <form className={styles.dialogForm} onSubmit={(e) => void submit(e)} noValidate>
          <div className={styles.dialogField}>
            <label htmlFor={codeId}>{lt('create.codeLabel')}</label>
            <input
              id={codeId}
              ref={codeRef}
              value={code}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={64}
              aria-invalid={errors.code ? 'true' : undefined}
              aria-describedby={`${codeId}-h${errors.code ? ` ${codeId}-e` : ''}`}
              onChange={(e) => {
                setCode(e.target.value);
                setErrors((x) => ({ ...x, code: undefined }));
              }}
            />
            <span id={`${codeId}-h`} className={schedule.muted}>
              {lt('create.codeHint')}
            </span>
            {errors.code ? (
              <span id={`${codeId}-e`} className={schedule.fieldError}>
                {errors.code}
              </span>
            ) : null}
          </div>
          <div className={styles.dialogField}>
            <label htmlFor={nameId}>{lt('create.nameLabel')}</label>
            <input
              id={nameId}
              ref={nameRef}
              value={name}
              autoComplete="off"
              maxLength={200}
              aria-invalid={errors.name ? 'true' : undefined}
              aria-describedby={`${nameId}-h${errors.name ? ` ${nameId}-e` : ''}`}
              onChange={(e) => {
                setName(e.target.value);
                setErrors((x) => ({ ...x, name: undefined }));
              }}
            />
            <span id={`${nameId}-h`} className={schedule.muted}>
              {lt('create.nameHint')}
            </span>
            {errors.name ? (
              <span id={`${nameId}-e`} className={schedule.fieldError}>
                {errors.name}
              </span>
            ) : null}
          </div>
          {general ? (
            <p role="alert" className={dialog.error}>
              {general}
            </p>
          ) : null}
          <div className={dialog.actions}>
            <button
              type="button"
              className={dialog.cancel}
              aria-disabled={busy || undefined}
              onClick={() => {
                if (!busy) onClose();
              }}
            >
              {t('common.cancel')}
            </button>
            <button type="submit" className={styles.submit} aria-disabled={busy || undefined}>
              {busy ? lt('create.saving') : lt('create.submit')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

/**
 * Delete confirmation that says what is lost (the translations of every doctor and floor, the
 * interface strings) and offers the reversible way out first: take it off the board instead.
 * Order: [Скасувати] [Прибрати з табло] (primary, safe) [Видалити назавжди] (red, last).
 */
export function DeleteLanguageDialog({
  item,
  canHide,
  busy,
  error,
  onDelete,
  onHide,
  onCancel,
}: {
  item: LanguageListItem;
  /** It is shown on the board now (and is not the only one): "take it off instead" is offered. */
  canHide: boolean;
  busy: boolean;
  error: string | null;
  onDelete: () => void;
  onHide: () => void;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const textId = useId();
  useFocusTrap(ref, {
    initialFocus: cancelRef,
    onEscape: () => {
      if (!busy) onCancel();
    },
  });
  const lost = {
    strings: item.strings.done,
    doctors: item.doctors.done,
    floors: item.floors.done,
  };
  const guard = (fn: () => void) => () => {
    if (!busy) fn();
  };
  return (
    <div className={dialog.overlay}>
      <div
        ref={ref}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={textId}
        className={dialog.dialog}
      >
        <h2 id={titleId} className={dialog.title}>
          {ltf('remove.title', { name: item.name })}
        </h2>
        <div id={textId} className={dialog.body}>
          <p className={dialog.text}>{lt('remove.text')}</p>
          <ul className={styles.lostList}>
            <li>{ltf('remove.lostStrings', lost)}</li>
            <li>{ltf('remove.lostDoctors', lost)}</li>
            <li>{ltf('remove.lostFloors', lost)}</li>
          </ul>
          <p className={dialog.warning}>{lt('remove.warning')}</p>
          <p className={dialog.text}>
            {canHide ? lt('remove.hideHint') : lt('remove.notShownHint')}
          </p>
        </div>
        {error ? (
          <p role="alert" className={dialog.error}>
            {error}
          </p>
        ) : null}
        <div className={dialog.actions}>
          <button
            type="button"
            ref={cancelRef}
            className={dialog.cancel}
            aria-disabled={busy || undefined}
            onClick={guard(onCancel)}
          >
            {t('common.cancel')}
          </button>
          {canHide ? (
            <button
              type="button"
              className={styles.submit}
              aria-disabled={busy || undefined}
              onClick={guard(onHide)}
            >
              {lt('remove.hideInstead')}
            </button>
          ) : null}
          <button
            type="button"
            className={dialog.danger}
            aria-disabled={busy || undefined}
            onClick={guard(onDelete)}
          >
            {busy ? lt('remove.deleting') : lt('remove.confirm')}
          </button>
        </div>
      </div>
    </div>
  );
}
