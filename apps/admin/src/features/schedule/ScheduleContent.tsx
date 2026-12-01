import type { ReactNode } from 'react';
import type { Doctor, Floor } from '@medtablo/shared';
import { t } from '../../i18n/uk.js';
import { EmptyState } from '../../ui/EmptyState.js';
import { ScheduleTable } from './ScheduleTable.js';
import { NEW, type useScheduleActions } from './useScheduleActions.js';
import styles from './Schedule.module.css';

interface Props {
  items: Doctor[] | undefined;
  floors: Floor[];
  floorsLoaded: boolean;
  loadError: string | null;
  floorFilter: string;
  filtersActive: boolean;
  canEdit: boolean;
  canMove: boolean;
  loading: boolean;
  addButton: ReactNode;
  actions: ReturnType<typeof useScheduleActions>;
  onRetry: () => void;
  onResetFilters: () => void;
}

/** The area under the toolbar: loading, error, one of the empty states, or the table. */
export function ScheduleContent(p: Props) {
  const { items } = p;
  if (p.loadError && !items) {
    return (
      <div role="alert" className={styles.alert}>
        <p>
          {t('schedule.loadError')}: {p.loadError}
        </p>
        <button type="button" className={styles.btn} onClick={p.onRetry}>
          {t('schedule.retry')}
        </button>
      </div>
    );
  }
  if (!items) {
    return (
      <p role="status" className={styles.muted}>
        {t('schedule.loading')}
      </p>
    );
  }
  if (items.length === 0 && p.actions.editingId !== NEW) {
    if (p.floorsLoaded && p.floors.length === 0 && p.canEdit) {
      return (
        <EmptyState
          title={t('schedule.noFloorsTitle')}
          text={t('schedule.noFloorsText')}
          action={<a href="#/floors">{t('schedule.noFloorsLink')}</a>}
        />
      );
    }
    if (p.filtersActive) {
      return (
        <EmptyState
          title={t('schedule.nothingFoundTitle')}
          text={t('schedule.nothingFoundText')}
          action={
            <button type="button" className={styles.btn} onClick={p.onResetFilters}>
              {t('schedule.resetFilters')}
            </button>
          }
        />
      );
    }
    return (
      <EmptyState
        title={t('schedule.emptyTitle')}
        text={p.canEdit ? t('schedule.emptyTextImport') : t('schedule.emptyReadOnly')}
        action={
          p.addButton ? <span className={styles.emptyActions}>{p.addButton}</span> : undefined
        }
      />
    );
  }
  return (
    <ScheduleTable
      items={items}
      floors={p.floors}
      defaultFloorId={p.floorFilter || p.floors[0]?.id || ''}
      showFloorColumn={p.floorFilter === ''}
      hasActions={p.canEdit}
      canMove={p.canMove}
      loading={p.loading}
      actions={p.actions}
    />
  );
}
