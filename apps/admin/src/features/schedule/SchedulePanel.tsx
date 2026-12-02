import { useEffect, useId, useMemo, useRef, useState, type ChangeEvent } from 'react';
import type { DoctorImportResult, Floor } from '@medtablo/shared';
import { listDoctors } from '../../api/doctors.js';
import { listFloors } from '../../api/floors.js';
import { useAnnouncer } from '../../app/hooks/useAnnouncer.js';
import { useAsync } from '../../app/hooks/useAsync.js';
import { useFocusAfterLoad } from '../../app/hooks/useFocusAfterLoad.js';
import { t, tf } from '../../i18n/uk.js';
import { ConfirmDialog } from '../../ui/ConfirmDialog.js';
import { ImportDialog } from './import/ImportDialog.js';
import { useExcelTransfer } from './useExcelTransfer.js';
import { floorOptionLabel } from './labels.js';
import { ScheduleContent } from './ScheduleContent.js';
import { useScheduleActions } from './useScheduleActions.js';
import styles from './Schedule.module.css';

const DEBOUNCE_MS = 300;

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return v;
}

/** "Знайдено 3 лікарів" / "Нічого не знайдено". */
function foundText(n: number): string {
  if (n === 0) return t('schedule.nothingFoundTitle');
  const one = n % 10 === 1 && n % 100 !== 11;
  return tf('schedule.foundCount', {
    n,
    doctors: t(one ? 'schedule.doctorsOne' : 'schedule.doctorsMany'),
  });
}

/**
 * Doctors table (task 2.2). The h1 belongs to Shell. After every change the list is reloaded
 * from the server (no optimistic updates), so the row always shows what was actually stored.
 */
export function SchedulePanel({ canEdit }: { canEdit: boolean }) {
  const [floorFilter, setFloorFilter] = useState('');
  const [search, setSearch] = useState('');
  const q = useDebounced(search.trim(), DEBOUNCE_MS);
  const floorsState = useAsync((signal) => listFloors(signal), []);
  const doctorsState = useAsync(
    (signal) =>
      listDoctors(
        { ...(floorFilter ? { floorId: floorFilter } : {}), ...(q ? { q } : {}) },
        signal,
      ),
    [floorFilter, q],
  );
  const rootRef = useRef<HTMLDivElement>(null);
  const { message, quiet, announce } = useAnnouncer();
  const focusAfter = useFocusAfterLoad(rootRef, doctorsState.settled, doctorsState.loading);
  const importBtnRef = useRef<HTMLButtonElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importResult, setImportResult] = useState<string | null>(null);
  const returnFocus = useRef(false);
  const transfer = useExcelTransfer(announce);
  const searchId = useId();
  const floorId = useId();

  const floors: Floor[] = useMemo(() => floorsState.data ?? [], [floorsState.data]);
  const items = doctorsState.data;
  const loadError = floorsState.error ?? doctorsState.error;
  const filtersActive = floorFilter !== '' || q !== '' || search.trim() !== '';
  const canMove = canEdit && floorFilter !== '' && search.trim() === '' && q === '';
  const reload = () => {
    floorsState.reload();
    doctorsState.reload();
  };
  const actions = useScheduleActions({
    items,
    floorFilter,
    loading: doctorsState.loading,
    reload: doctorsState.reload,
    announce,
    focusAfter,
  });

  // Tell screen-reader users what a search / floor change found (once the new list is in).
  const filterKey = `${floorFilter}|${q}`;
  const seenKey = useRef(filterKey);
  const announcedKey = useRef(filterKey);
  const settledAtChange = useRef(doctorsState.settled);
  useEffect(() => {
    if (seenKey.current !== filterKey) {
      seenKey.current = filterKey;
      settledAtChange.current = doctorsState.settled;
    }
    if (announcedKey.current === filterKey || doctorsState.loading || !items) return;
    if (doctorsState.settled <= settledAtChange.current) return; // still the previous list
    announcedKey.current = filterKey;
    announce(foundText(items.length));
  });

  // Focus goes back to the import button only after the dialog is unmounted and the page is no
  // longer inert (a focus() call on an inert element is silently ignored by the browser).
  useEffect(() => {
    if (importFile === null && returnFocus.current) {
      returnFocus.current = false;
      importBtnRef.current?.focus();
    }
  }, [importFile]);

  function pickFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ''; // the same file can be chosen again after a fix
    if (file) {
      setImportResult(null);
      setImportFile(file);
    }
  }
  function closeImport() {
    returnFocus.current = true;
    setImportFile(null);
  }
  function pickAnother() {
    // If the user cancels the file chooser, nothing else would move the focus off <body>.
    // Choosing a file mounts a new dialog, which takes the focus itself.
    returnFocus.current = true;
    setImportFile(null);
    fileRef.current?.click();
  }
  function closeResult() {
    importBtnRef.current?.focus(); // the box is about to disappear
    setImportResult(null);
    announce('');
  }
  function importDone(r: DoctorImportResult) {
    returnFocus.current = true;
    setImportFile(null);
    const text = tf('schedule.import.done', { ...r });
    announce(text);
    setImportResult(text);
    reload();
  }

  const addButton =
    canEdit && floors.length > 0 ? (
      <button
        type="button"
        className={styles.primary}
        data-add
        disabled={actions.editingId !== null}
        onClick={() => {
          setImportResult(null);
          actions.startAdd();
        }}
      >
        {t('schedule.add')}
      </button>
    ) : null;

  return (
    <div ref={rootRef} className={styles.panel}>
      <div className={styles.toolbar}>
        <div className={styles.field}>
          <label htmlFor={searchId}>{t('schedule.search')}</label>
          <input
            id={searchId}
            type="search"
            value={search}
            placeholder={t('schedule.searchPlaceholder')}
            maxLength={100}
            onChange={(e) => {
              setImportResult(null);
              setSearch(e.target.value);
            }}
          />
        </div>
        <div className={styles.field}>
          <label htmlFor={floorId}>{t('schedule.floorFilter')}</label>
          <select
            id={floorId}
            value={floorFilter}
            onChange={(e) => {
              setImportResult(null);
              setFloorFilter(e.target.value);
            }}
          >
            <option value="">{t('schedule.allFloors')}</option>
            {floors.map((f) => (
              <option key={f.id} value={f.id}>
                {floorOptionLabel(f)}
              </option>
            ))}
          </select>
        </div>
        {addButton}
      </div>
      <div className={styles.excelBar} role="group" aria-label={t('schedule.excel.group')}>
        {canEdit ? (
          <>
            <button
              type="button"
              ref={importBtnRef}
              className={styles.btn}
              onClick={() => fileRef.current?.click()}
            >
              {t('schedule.excel.import')}
            </button>
            <input
              ref={fileRef}
              type="file"
              accept=".xlsx"
              hidden
              aria-label={t('schedule.excel.importFile')}
              onChange={pickFile}
            />
          </>
        ) : null}
        <button
          type="button"
          className={styles.btn}
          aria-disabled={transfer.busy || undefined}
          onClick={() => void transfer.exportXlsx()}
        >
          {t('schedule.excel.export')}
        </button>
        <button
          type="button"
          className={styles.btn}
          aria-disabled={transfer.busy || undefined}
          onClick={() => void transfer.copyTsv()}
        >
          {t('schedule.excel.copy')}
        </button>
      </div>
      {canEdit && !canMove && items && items.length > 1 ? (
        <p className={styles.muted}>{t('schedule.moveHint')}</p>
      ) : null}
      {/* The result box shows the import result; the live region then only announces it. */}
      <p
        role="status"
        className={
          quiet || (message !== '' && message === importResult) ? 'sr-only' : styles.status
        }
      >
        {message}
      </p>
      {importResult ? (
        <div className={styles.resultBox}>
          <span aria-hidden="true" className={styles.resultIcon}>
            ✓
          </span>
          <p>{importResult}</p>
          <button
            type="button"
            className={styles.resultClose}
            aria-label={t('schedule.excel.closeResult')}
            onClick={closeResult}
          >
            <span aria-hidden="true">×</span>
          </button>
        </div>
      ) : null}
      {transfer.error ? (
        <p role="alert" className={styles.error}>
          {transfer.error}
        </p>
      ) : null}
      {actions.actionError ? (
        <p role="alert" className={styles.error}>
          {actions.actionError}
        </p>
      ) : null}
      {loadError && items ? (
        <div role="alert" className={styles.alert}>
          <p>
            {t('schedule.loadError')}: {loadError}
          </p>
          <button type="button" className={styles.btn} onClick={reload}>
            {t('schedule.retry')}
          </button>
        </div>
      ) : null}
      <ScheduleContent
        items={items}
        floors={floors}
        floorsLoaded={floorsState.data !== undefined}
        loadError={loadError}
        floorFilter={floorFilter}
        filtersActive={filtersActive}
        canEdit={canEdit}
        canMove={canMove}
        loading={doctorsState.loading}
        addButton={addButton}
        actions={actions}
        onRetry={reload}
        onResetFilters={() => {
          setSearch('');
          setFloorFilter('');
        }}
      />
      {importFile ? (
        <ImportDialog
          file={importFile}
          onClose={closeImport}
          onDone={importDone}
          onPickAnother={pickAnother}
        />
      ) : null}
      {actions.toDelete ? (
        <ConfirmDialog
          title={t('schedule.confirmTitle')}
          text={tf('schedule.confirmText', { name: actions.toDelete.name })}
          confirmLabel={t('schedule.confirmYes')}
          error={actions.deleteError}
          busy={actions.deleting}
          onConfirm={() => void actions.confirmDelete()}
          onCancel={actions.cancelDelete}
        />
      ) : null}
    </div>
  );
}
