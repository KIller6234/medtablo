import { boardViewUpdateSchema, DEFAULT_BOARD_VIEW, type BoardView } from '@medtablo/shared';
import { useEffect, useId, useState, type FormEvent } from 'react';
import { ApiError } from '../../api/errors.js';
import { getLangRotation, saveLangRotation } from '../../api/langRotation.js';
import { useAnnouncer } from '../../app/hooks/useAnnouncer.js';
import { t } from '../../i18n/uk.js';
import schedule from '../schedule/Schedule.module.css';
import styles from './Appearance.module.css';

const whole = (v: string): number | null => (/^\d{1,3}$/.test(v.trim()) ? Number(v) : null);

/**
 * Rows per board page and the page-flip period (R1.7). Sends only `{ boardView }`, so a stale copy
 * of the language rotation can never overwrite someone else's change. Read-only for editor/viewer.
 */
export function BoardViewPanel({ canEdit }: { canEdit: boolean }) {
  /** `undefined` = loading; `null` = never saved (the board fills pages by height). */
  const [saved, setSaved] = useState<BoardView | null | undefined>(undefined);
  const [rows, setRows] = useState('');
  const [secs, setSecs] = useState('');
  const [errors, setErrors] = useState<{ rows?: string; secs?: string }>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const { message, announce } = useAnnouncer();
  const rowsId = useId();
  const secsId = useId();
  const unchangedId = useId();

  useEffect(() => {
    const ctrl = new AbortController();
    getLangRotation(ctrl.signal).then(
      (v) => {
        setSaved(v.boardView);
        setRows(String((v.boardView ?? DEFAULT_BOARD_VIEW).rowsPerPage));
        setSecs(String((v.boardView ?? DEFAULT_BOARD_VIEW).pageSeconds));
      },
      (err: unknown) => {
        if (!ctrl.signal.aborted)
          setLoadError(
            `${t('appearance.boardLoadError')}: ${err instanceof ApiError ? err.message : t('common.error')}`,
          );
      },
    );
    return () => ctrl.abort();
  }, []);

  if (loadError) {
    return (
      <div className={schedule.panel}>
        <p role="alert" className={schedule.error}>
          {loadError}
        </p>
      </div>
    );
  }
  if (saved === undefined) {
    return (
      <div className={schedule.panel}>
        <p role="status" className={schedule.muted}>
          {t('appearance.boardLoading')}
        </p>
      </div>
    );
  }

  const dirty =
    saved === null ||
    String(saved.rowsPerPage) !== rows.trim() ||
    String(saved.pageSeconds) !== secs.trim();

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!canEdit || busy || !dirty) return;
    const r = whole(rows);
    const s = whole(secs);
    const parsed = boardViewUpdateSchema.safeParse({
      boardView: { rowsPerPage: r, pageSeconds: s },
    });
    if (!parsed.success) {
      const bad = new Set(parsed.error.issues.map((i) => i.path[1]));
      setErrors({
        ...(bad.has('rowsPerPage') ? { rows: t('appearance.boardRowsError') } : {}),
        ...(bad.has('pageSeconds') ? { secs: t('appearance.boardSecondsError') } : {}),
      });
      // Focus goes to the first invalid field, so a keyboard user lands on what to fix.
      document.getElementById(bad.has('rowsPerPage') ? rowsId : secsId)?.focus();
      return;
    }
    setErrors({});
    setBusy(true);
    setError(null);
    try {
      const v = await saveLangRotation(parsed.data);
      const now = v.boardView ?? parsed.data.boardView ?? DEFAULT_BOARD_VIEW;
      setSaved(now);
      setRows(String(now.rowsPerPage));
      setSecs(String(now.pageSeconds));
      announce(t('appearance.boardSaved'));
    } catch (err) {
      setError(
        `${t('appearance.saveError')}: ${err instanceof ApiError ? err.message : t('common.error')}`,
      );
    } finally {
      setBusy(false);
    }
  }

  const field = (
    id: string,
    label: string,
    hint: string,
    value: string,
    set: (v: string) => void,
    err: string | undefined,
  ) => (
    <div className={styles.numberField}>
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        maxLength={3}
        value={value}
        readOnly={!canEdit}
        aria-invalid={err ? true : undefined}
        aria-describedby={err ? `${id}-hint ${id}-err` : `${id}-hint`}
        onChange={(e) => {
          set(e.target.value);
          // The message goes away once the value is changed; the next save checks again.
          setErrors((x) => (id === rowsId ? { ...x, rows: undefined } : { ...x, secs: undefined }));
        }}
      />
      <span id={`${id}-hint`} className={schedule.hint}>
        {hint}
      </span>
      {err ? (
        <span id={`${id}-err`} className={schedule.error}>
          {err}
        </span>
      ) : null}
    </div>
  );

  return (
    <form
      className={`${schedule.panel} ${styles.form}`}
      onSubmit={(e) => void submit(e)}
      noValidate
    >
      <h2 className={styles.legend}>{t('appearance.boardTitle')}</h2>
      <p className={schedule.muted}>{t('appearance.boardIntro')}</p>
      <div className={styles.numberRow}>
        {field(
          rowsId,
          t('appearance.boardRowsLabel'),
          t('appearance.boardRowsHint'),
          rows,
          setRows,
          errors.rows,
        )}
        {field(
          secsId,
          t('appearance.boardSecondsLabel'),
          t('appearance.boardSecondsHint'),
          secs,
          setSecs,
          errors.secs,
        )}
      </div>
      {canEdit ? (
        <div className={styles.actions}>
          <button
            type="submit"
            className={schedule.primary}
            aria-disabled={!dirty || busy}
            aria-describedby={!dirty && !busy ? unchangedId : undefined}
          >
            {busy ? t('appearance.boardSaving') : t('appearance.boardSave')}
          </button>
          {!dirty && !busy ? (
            <span id={unchangedId} className={schedule.muted}>
              {t('appearance.boardUnchanged')}
            </span>
          ) : null}
        </div>
      ) : (
        <p className={schedule.muted} role="note">
          {t('appearance.boardReadOnly')}
        </p>
      )}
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
