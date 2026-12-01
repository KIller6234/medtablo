import { useId, useRef } from 'react';
import type { Floor } from '@medtablo/shared';
import { listFloors } from '../../api/floors.js';
import { useAnnouncer } from '../../app/hooks/useAnnouncer.js';
import { useAsync } from '../../app/hooks/useAsync.js';
import { useFocusAfterLoad } from '../../app/hooks/useFocusAfterLoad.js';
import { t, tf } from '../../i18n/uk.js';
import { ConfirmDialog } from '../../ui/ConfirmDialog.js';
import { EmptyState } from '../../ui/EmptyState.js';
import schedule from '../schedule/Schedule.module.css';
import { FloorEditRow } from './FloorEditRow.js';
import { FloorRow } from './FloorRow.js';
import { NEW, useFloorActions } from './useFloorActions.js';
import styles from './Floors.module.css';

/**
 * Floors table (task 2.4). The h1 belongs to Shell. After every change the list is reloaded from
 * the server (no optimistic updates), so a row shows what was actually stored.
 */
export function FloorsPanel({ canEdit }: { canEdit: boolean }) {
  const state = useAsync((signal) => listFloors(signal), []);
  const rootRef = useRef<HTMLDivElement>(null);
  const { message, quiet, announce } = useAnnouncer();
  const focusAfter = useFocusAfterLoad(rootRef, state.settled, state.loading);
  const captionId = useId();
  const a = useFloorActions({ reload: state.reload, announce, focusAfter });
  const items: Floor[] | undefined = state.data;

  const addButton = canEdit ? (
    <button
      type="button"
      className={schedule.primary}
      data-add
      disabled={a.editingId !== null}
      onClick={a.startAdd}
    >
      {t('floors.add')}
    </button>
  ) : null;

  const retry = (
    <button type="button" className={schedule.btn} onClick={state.reload}>
      {t('floors.retry')}
    </button>
  );

  let content;
  if (state.error && !items) {
    content = (
      <div role="alert" className={schedule.alert}>
        <p>
          {t('floors.loadError')}: {state.error}
        </p>
        {retry}
      </div>
    );
  } else if (!items) {
    content = (
      <p role="status" className={schedule.muted}>
        {t('floors.loading')}
      </p>
    );
  } else if (items.length === 0 && a.editingId !== NEW) {
    content = (
      <EmptyState
        title={t('floors.emptyTitle')}
        text={canEdit ? t('floors.emptyTextEdit') : t('floors.emptyReadOnly')}
        action={addButton ?? undefined}
      />
    );
  } else {
    const colSpan = canEdit ? 6 : 5;
    content = (
      <div
        className={`${schedule.scroll} ${styles.scroll}`}
        role="region"
        aria-labelledby={captionId}
        tabIndex={0}
        data-region
      >
        <table className={`${schedule.table} ${styles.table}`} lang="uk">
          <caption id={captionId} className="sr-only">
            {t('floors.tableLabel')}
          </caption>
          <colgroup>
            <col className={styles.colNumber} />
            <col className={styles.colName} />
            <col />
            <col className={styles.colCount} />
            <col className={styles.colCount} />
            {canEdit ? <col className={schedule.colActions} /> : null}
          </colgroup>
          <thead>
            <tr>
              <th scope="col">{t('floors.colNumber')}</th>
              <th scope="col">{t('floors.colName')}</th>
              <th scope="col">{t('floors.colShelter')}</th>
              <th scope="col">{t('floors.colDoctors')}</th>
              <th scope="col">{t('floors.colScreens')}</th>
              {canEdit ? <th scope="col">{t('floors.colActions')}</th> : null}
            </tr>
          </thead>
          <tbody>
            {a.editingId === NEW ? (
              <FloorEditRow
                key={NEW}
                floor={undefined}
                colSpan={colSpan}
                onSubmit={(p) => a.save(undefined, p)}
                onCancel={() => a.closeEditor(['[data-add]'])}
              />
            ) : null}
            {items.map((f) =>
              a.editingId === f.id ? (
                <FloorEditRow
                  key={f.id}
                  floor={f}
                  colSpan={colSpan}
                  onSubmit={(p) => a.save(f, p)}
                  onCancel={() => a.closeEditor([`[data-edit-floor="${f.id}"]`])}
                />
              ) : (
                <FloorRow
                  key={f.id}
                  floor={f}
                  actions={
                    canEdit
                      ? {
                          locked: a.editingId !== null,
                          busy: state.loading,
                          onEdit: () => a.startEdit(f),
                          onDelete: () => a.askDelete(f),
                        }
                      : null
                  }
                />
              ),
            )}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <div ref={rootRef} className={schedule.panel}>
      {items && items.length > 0 ? (
        <div className={schedule.toolbar}>
          {addButton}
          <p className={`${schedule.muted} ${styles.note}`}>{t('floors.intro')}</p>
        </div>
      ) : null}
      <p role="status" className={message && !quiet ? schedule.status : 'sr-only'}>
        {message}
      </p>
      {state.error && items ? (
        <div role="alert" className={schedule.alert}>
          <p>
            {t('floors.loadError')}: {state.error}
          </p>
          {retry}
        </div>
      ) : null}
      {content}
      {a.toDelete ? (
        <ConfirmDialog
          title={tf(a.blocked ? 'floors.blockedTitle' : 'floors.confirmTitle', {
            n: a.toDelete.number,
          })}
          text={a.blocked ?? tf('floors.confirmText', { n: a.toDelete.number })}
          confirmLabel={t('floors.confirmYes')}
          cancelLabel={a.blocked ? t('floors.blockedOk') : undefined}
          hideConfirm={a.blocked !== null}
          error={a.deleteError}
          busy={a.deleting}
          onConfirm={() => void a.confirmDelete()}
          onCancel={a.cancelDelete}
        />
      ) : null}
    </div>
  );
}
