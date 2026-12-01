import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { Floor } from '@medtablo/shared';
import { listDoctors, listFloors } from '../../api/doctors.js';
import { useAnnouncer } from '../../app/hooks/useAnnouncer.js';
import { useAsync } from '../../app/hooks/useAsync.js';
import { useFocusAfterLoad } from '../../app/hooks/useFocusAfterLoad.js';
import { t, tf } from '../../i18n/uk.js';
import { ConfirmDialog } from '../../ui/ConfirmDialog.js';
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
  const { message, announce } = useAnnouncer();
  const focusAfter = useFocusAfterLoad(rootRef, doctorsState.settled, doctorsState.loading);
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

  const addButton =
    canEdit && floors.length > 0 ? (
      <button
        type="button"
        className={styles.primary}
        data-add
        disabled={actions.editingId !== null}
        onClick={actions.startAdd}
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
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <div className={styles.field}>
          <label htmlFor={floorId}>{t('schedule.floorFilter')}</label>
          <select id={floorId} value={floorFilter} onChange={(e) => setFloorFilter(e.target.value)}>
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
      {canEdit && !canMove && items && items.length > 1 ? (
        <p className={styles.muted}>{t('schedule.moveHint')}</p>
      ) : null}
      <p role="status" className={styles.status}>
        {message}
      </p>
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
