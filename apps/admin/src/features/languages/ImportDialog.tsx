import {
  LOCALE_FOLDER_LIMITS,
  languageNameSchema,
  parseLocaleFolder,
  type FolderIssue,
  type ImportMode,
  type LocaleImportCommit,
  type LocaleImportPreview,
} from '@medtablo/shared';
import { useCallback, useEffect, useId, useRef, useState, type DragEvent } from 'react';
import { ApiError } from '../../api/errors.js';
import { commitLocaleImport, previewLocaleImport } from '../../api/languages.js';
import { useFocusTrap } from '../../app/hooks/useFocusTrap.js';
import { t } from '../../i18n/uk.js';
import dialog from '../../ui/ConfirmDialog.module.css';
import schedule from '../schedule/Schedule.module.css';
import { lt, ltf, languagesText } from './messages.js';
import { describeSaveError } from './saveError.js';
import styles from './Languages.module.css';

const SHOWN_ROWS = 50;

type Issue = { file: string; key?: string | undefined; reason: string };

function reasonText(reason: string): string {
  const table = languagesText.io.reason as Record<string, string>;
  return table[reason] ?? table.generic!;
}

function zipText(reason: string): string {
  const table = languagesText.io.reasonZip as Record<string, string>;
  return (table[reason] ?? lt('io.fileBad'))
    .replace('{max}', String(LOCALE_FOLDER_LIMITS.files))
    .replace('{kb}', String(LOCALE_FOLDER_LIMITS.fileBytes / 1024))
    .replace('{total}', String(LOCALE_FOLDER_LIMITS.totalBytes / 1024));
}

/** A list of file / key / reason: a real table so a screen reader reads the columns. */
function IssueTable({
  issues,
  caption,
  total = issues.length,
}: {
  issues: Issue[];
  caption: string;
  /** All items, when the list was cut by the server. */
  total?: number;
}) {
  const shown = issues.slice(0, SHOWN_ROWS);
  return (
    <table className={styles.issues}>
      <caption>{caption}</caption>
      <thead>
        <tr>
          <th scope="col">{lt('io.colFile')}</th>
          <th scope="col">{lt('io.colKey')}</th>
          <th scope="col">{lt('io.colReason')}</th>
        </tr>
      </thead>
      <tbody>
        {shown.map((i, n) => (
          <tr key={n}>
            <td>{i.file}</td>
            <td>{i.key ?? ''}</td>
            <td>{reasonText(i.reason)}</td>
          </tr>
        ))}
        {total > shown.length ? (
          <tr>
            <td colSpan={3}>{ltf('io.more', { n: total - shown.length })}</td>
          </tr>
        ) : null}
      </tbody>
    </table>
  );
}

interface Loaded {
  files: Record<string, string>;
  /** Problems found in the browser (not UTF-8, folder rules): the server is not asked. */
  local: Issue[];
  /** Local warnings about unknown files and keys. */
  localIgnored: Issue[];
  localIgnoredTotal: number;
}

/**
 * Import of a language folder from a .zip (ADR 0011 decision 3, task 4.3c). The archive is read
 * HERE, with the guard of `lib/zip`; only JSON text goes to the server, twice: preview (writes
 * nothing) and commit (validates everything again). Merge is the default, replace needs a
 * confirmation. Admin only: the panel does not offer it to anyone else.
 */
export function ImportDialog({
  onClose,
  onDone,
}: {
  onClose: () => void;
  onDone: (result: LocaleImportCommit, name: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const pickRef = useRef<HTMLInputElement>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const nameId = useId();
  const [busy, setBusy] = useState<null | 'reading' | 'checking' | 'commit'>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [preview, setPreview] = useState<LocaleImportPreview | null>(null);
  const [serverIssues, setServerIssues] = useState<Issue[] | null>(null);
  const [mode, setMode] = useState<ImportMode>('merge');
  const [name, setName] = useState('');
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [dragging, setDragging] = useState(false);
  // A newer request makes an older answer irrelevant.
  const seq = useRef(0);
  // The result block takes the focus when it first appears, not on every re-preview (the mode radios keep it).
  const resultFocused = useRef(false);

  useFocusTrap(ref, {
    initialFocus: pickRef,
    onEscape: () => {
      if (busy !== 'commit') onClose();
    },
  });

  const nameOk = languageNameSchema.safeParse(name).success;

  const runPreview = useCallback(
    async (files: Record<string, string>, m: ImportMode, n: string) => {
      const mine = ++seq.current;
      setBusy('checking');
      setProblem(null);
      try {
        const body = {
          files,
          mode: m,
          ...(languageNameSchema.safeParse(n).success ? { name: n } : {}),
        };
        const res = await previewLocaleImport(body);
        if (mine !== seq.current) return false;
        setPreview(res);
        setServerIssues(null);
        return true;
      } catch (err) {
        if (mine !== seq.current) return false;
        setPreview(null);
        setProblem(describeSaveError(err).message);
        return false;
      } finally {
        if (mine === seq.current) setBusy(null);
      }
    },
    [],
  );

  async function choose(file: File | undefined) {
    if (!file || busy) return;
    seq.current += 1;
    setBusy('reading');
    setProblem(null);
    setLoaded(null);
    setPreview(null);
    setServerIssues(null);
    setConfirmReplace(false);
    resultFocused.current = false;
    let zip: Awaited<ReturnType<typeof import('./localeZip.js').readLocaleZip>>;
    try {
      // The zip code is a lazy chunk: it may fail to load (offline) or the file may be unreadable.
      const { readLocaleZip } = await import('./localeZip.js');
      zip = await readLocaleZip(file);
    } catch {
      setProblem(lt('io.readFailed'));
      setBusy(null);
      return;
    }
    if (!zip.ok) {
      setProblem(zipText(zip.reason));
      setBusy(null);
      return;
    }
    const parsed = parseLocaleFolder(zip.files);
    // A file that is not UTF-8 was read as empty text: its `not_json` is already in `zip.problems`.
    const local: Issue[] = [
      ...zip.problems,
      ...parsed.errors.filter(
        (e) => !(e.reason === 'not_json' && zip.problems.some((p) => p.file === e.file)),
      ),
    ];
    const next: Loaded = {
      files: zip.files,
      local,
      localIgnored: parsed.ignored,
      localIgnoredTotal: parsed.ignoredTotal,
    };
    setLoaded(next);
    if (parsed.name) setName(parsed.name);
    if (local.length > 0) {
      setBusy(null);
      return;
    }
    await runPreview(zip.files, mode, parsed.name ?? name);
  }

  useEffect(() => {
    if (resultFocused.current) return;
    if (preview || (loaded && loaded.local.length > 0) || serverIssues) {
      resultFocused.current = true;
      resultRef.current?.focus();
    }
  }, [preview, loaded, serverIssues]);

  function changeMode(m: ImportMode) {
    setMode(m);
    setConfirmReplace(false);
    // Also while a check runs: the newer request makes the older answer stale (`seq`).
    if (loaded && loaded.local.length === 0) void runPreview(loaded.files, m, name);
  }

  async function commit() {
    if (!loaded || !preview || busy) return;
    setBusy('commit');
    setProblem(null);
    try {
      const res = await commitLocaleImport({
        files: loaded.files,
        mode,
        ...(nameOk ? { name } : {}),
        expect: { added: preview.added, changed: preview.changed, cleared: preview.cleared },
      });
      onDone(res, preview.name || name.trim() || res.code);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'invalid_import' && Array.isArray(err.details)) {
        setServerIssues(err.details as FolderIssue[]);
        setPreview(null);
      } else if (err instanceof ApiError && err.code === 'import_changed') {
        // Someone wrote in between: what the user confirmed is not what would happen. Show the fresh numbers.
        setConfirmReplace(false);
        setBusy(null);
        // The 409 text is only true when the fresh preview arrived; otherwise its own error stays.
        if (await runPreview(loaded.files, mode, name)) setProblem(lt('io.changed409'));
        return;
      } else {
        setProblem(describeSaveError(err).message);
      }
      setBusy(null);
    }
  }

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    void choose(e.dataTransfer.files[0]);
  };

  const errors: Issue[] =
    loaded && loaded.local.length > 0
      ? loaded.local
      : (serverIssues ??
        (preview ? preview.errors.filter((e) => !(e.reason === 'no_name' && nameOk)) : []));
  const ignored: Issue[] = preview ? preview.ignored : (loaded?.localIgnored ?? []);
  const ignoredTotal = Math.max(
    ignored.length,
    preview ? preview.ignoredTotal : (loaded?.localIgnoredTotal ?? 0),
  );
  const needsName = !!preview && preview.needsName;
  const replaceBlocked = mode === 'replace' && !!preview && preview.cleared > 0 && !confirmReplace;
  const canCommit =
    !!preview && errors.length === 0 && (!needsName || nameOk) && !replaceBlocked && busy === null;
  const nothing =
    !!preview && preview.added + preview.changed + preview.cleared === 0 && !preview.needsName;
  const status =
    busy === 'reading'
      ? lt('io.reading')
      : busy === 'checking'
        ? lt('io.checking')
        : busy === 'commit'
          ? lt('io.committing')
          : '';

  return (
    <div className={dialog.overlay}>
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={`${dialog.dialog} ${styles.ioDialog}`}
      >
        <h2 id={titleId} className={dialog.title}>
          {lt('io.title')}
        </h2>
        <p className={dialog.text}>{lt('io.intro')}</p>

        <div
          className={`${styles.drop} ${dragging ? styles.dropActive : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
        >
          <label htmlFor={`${titleId}-file`}>{lt('io.pickLabel')}</label>
          <input
            id={`${titleId}-file`}
            ref={pickRef}
            type="file"
            accept=".zip,application/zip"
            aria-describedby={`${titleId}-drop`}
            disabled={busy !== null}
            onChange={(e) => {
              void choose(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          <span id={`${titleId}-drop`} className={schedule.muted}>
            {dragging ? lt('io.dropActive') : lt('io.drop')}
          </span>
        </div>

        <p role="status" className={status ? schedule.status : 'sr-only'}>
          {status}
        </p>
        {problem ? (
          <p role="alert" className={dialog.error}>
            {problem}
          </p>
        ) : null}

        <div ref={resultRef} tabIndex={-1} className={styles.ioResult}>
          {preview ? (
            <>
              <p>
                <strong>
                  {preview.exists
                    ? ltf('io.language', { name: preview.name ?? preview.code, code: preview.code })
                    : ltf('io.languageNew', { code: preview.code })}
                </strong>
              </p>
              <p className={schedule.muted}>
                {preview.exists ? lt('io.exists') : lt('io.willCreate')}
              </p>
            </>
          ) : null}

          {needsName ? (
            <div className={styles.dialogField}>
              <label htmlFor={nameId}>{lt('io.nameLabel')}</label>
              <input
                id={nameId}
                value={name}
                autoComplete="off"
                maxLength={200}
                aria-invalid={name !== '' && !nameOk ? 'true' : undefined}
                aria-describedby={`${nameId}-h`}
                onChange={(e) => setName(e.target.value)}
              />
              <span id={`${nameId}-h`} className={schedule.muted}>
                {lt('io.nameHint')}
              </span>
            </div>
          ) : null}

          {preview && errors.length === 0 ? (
            <>
              <fieldset className={styles.fieldset}>
                <legend>{lt('io.modeLegend')}</legend>
                <label className={styles.radioRow}>
                  <input
                    type="radio"
                    name={`${titleId}-mode`}
                    checked={mode === 'merge'}
                    disabled={busy === 'commit'}
                    onChange={() => changeMode('merge')}
                  />
                  {lt('io.modeMerge')}
                </label>
                <label className={styles.radioRow}>
                  <input
                    type="radio"
                    name={`${titleId}-mode`}
                    checked={mode === 'replace'}
                    disabled={busy === 'commit'}
                    onChange={() => changeMode('replace')}
                  />
                  {lt('io.modeReplace')}
                </label>
              </fieldset>
              <ul className={styles.counts} aria-label={lt('io.countsTitle')}>
                <li>{ltf('io.added', { n: preview.added })}</li>
                <li>{ltf('io.changed', { n: preview.changed })}</li>
                <li>{ltf('io.unchanged', { n: preview.unchanged })}</li>
                {mode === 'replace' ? <li>{ltf('io.cleared', { n: preview.cleared })}</li> : null}
              </ul>
              {nothing ? <p className={schedule.muted}>{lt('io.nothing')}</p> : null}
              {mode === 'replace' && preview.cleared > 0 ? (
                <div className={styles.replaceWarn}>
                  <p className={dialog.warning}>{ltf('io.replaceWarn', { n: preview.cleared })}</p>
                  <label className={styles.radioRow}>
                    <input
                      type="checkbox"
                      checked={confirmReplace}
                      onChange={(e) => setConfirmReplace(e.target.checked)}
                    />
                    {lt('io.replaceConfirm')}
                  </label>
                </div>
              ) : null}
            </>
          ) : null}

          {errors.length > 0 ? (
            <>
              <p role="alert" className={dialog.error}>
                {ltf('io.errorsTitle', { n: errors.length })}
              </p>
              <IssueTable issues={errors} caption={ltf('io.errorsCaption', { n: errors.length })} />
            </>
          ) : null}
          {ignored.length > 0 ? (
            <IssueTable
              issues={ignored}
              total={ignoredTotal}
              caption={ltf('io.ignoredTitle', { n: ignoredTotal })}
            />
          ) : null}
        </div>

        <div className={dialog.actions}>
          <button
            type="button"
            className={dialog.cancel}
            aria-disabled={busy === 'commit' || undefined}
            onClick={() => {
              if (busy !== 'commit') onClose();
            }}
          >
            {preview || loaded || problem ? t('common.cancel') : lt('io.close')}
          </button>
          <button
            type="button"
            className={styles.submit}
            aria-disabled={!canCommit || undefined}
            onClick={() => {
              if (canCommit) void commit();
            }}
          >
            {busy === 'commit' ? lt('io.committing') : lt('io.commit')}
          </button>
        </div>
      </div>
    </div>
  );
}
