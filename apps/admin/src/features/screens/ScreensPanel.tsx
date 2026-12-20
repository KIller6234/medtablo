import { useId, useRef, useState } from 'react';
import { listScreenFloors } from '../../api/floors.js';
import { listScreenGroups } from '../../api/screens.js';
import { useAnnouncer } from '../../app/hooks/useAnnouncer.js';
import { useAsync } from '../../app/hooks/useAsync.js';
import { useFocusAfterLoad } from '../../app/hooks/useFocusAfterLoad.js';
import { t, tf } from '../../i18n/uk.js';
import { ConfirmDialog } from '../../ui/ConfirmDialog.js';
import { EmptyState } from '../../ui/EmptyState.js';
import schedule from '../schedule/Schedule.module.css';
import { BulkBar } from './BulkBar.js';
import { GroupsSection } from './GroupsSection.js';
import { PairDialog } from './PairDialog.js';
import { ScreensTable } from './ScreensTable.js';
import { summaryText, useOfflineAnnouncement } from './useOfflineAnnouncement.js';
import { useScreenActions } from './useScreenActions.js';
import { useScreenList } from './useScreenList.js';
import styles from './Screens.module.css';

/**
 * Screens table (task 2.5). The h1 belongs to Shell. The list refreshes itself every 20 s while
 * the tab is visible; after every action it is reloaded from the server.
 */
export function ScreensPanel({
  canEdit,
  canUnpair = false,
}: {
  canEdit: boolean;
  /** Administrator or owner: unpairing takes a TV off the wall (the server refuses editors). */
  canUnpair?: boolean;
}) {
  const list = useScreenList();
  const floors = useAsync((signal) => listScreenFloors(signal), []);
  const allFloors = floors.data?.allFloorsAllowed ?? true;
  const rootRef = useRef<HTMLDivElement>(null);
  const { message, quiet, announce } = useAnnouncer();
  const focusAfter = useFocusAfterLoad(rootRef, list.settled, list.loading);
  const a = useScreenActions({ items: list.items, reload: list.reload, announce, focusAfter });
  const offlineNote = useOfflineAnnouncement(list.items);
  const items = list.items;
  const groupList = useAsync((signal) => listScreenGroups(signal), []);
  const groups = groupList.data?.items ?? [];
  const canManage = canEdit && groupList.data?.canManage === true;
  const [showGroups, setShowGroups] = useState(false);
  const groupsId = useId();
  // '' = every screen, 'none' = without a group, else a group id (a deleted one counts as '').
  const [filterValue, setFilter] = useState('');
  const filter =
    filterValue === 'none' || groups.some((g) => g.id === filterValue) ? filterValue : '';
  if (groupList.data && filter !== filterValue) setFilter(filter);
  // An action met a screen or group that is gone: the lists are reloaded, the message stays here.
  const [stale, setStale] = useState<string | null>(null);
  const reloadStale = (message: string) => {
    setStale(message);
    list.reload();
    groupList.reload();
  };
  const selectAll = useRef<HTMLInputElement>(null);
  const shown = (items ?? []).filter(
    (s) => !filter || (filter === 'none' ? s.groupId === null : s.groupId === filter),
  );
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  // Only what is on screen is acted on.
  const selected = shown.filter((s) => picked.has(s.id)).map((s) => s.id);
  const selectedSet = new Set(selected);
  const toggle = (id: string) => {
    const next = new Set(selectedSet);
    if (!next.delete(id)) next.add(id);
    setPicked(next);
  };

  const connect = canEdit ? (
    <button
      type="button"
      className={schedule.primary}
      data-connect
      disabled={a.editingId !== null}
      onClick={a.startPair}
    >
      {t('screens.connect')}
    </button>
  ) : null;
  const retry = (
    <button type="button" className={schedule.btn} onClick={list.reload}>
      {t('screens.retry')}
    </button>
  );
  const loadError = list.error ? (
    <div role="alert" className={schedule.alert}>
      <p>
        {t('screens.loadError')}: {list.error}
      </p>
      {retry}
    </div>
  ) : null;

  let content;
  if (!items) {
    content = list.error ? null : (
      <p role="status" className={schedule.muted}>
        {t('screens.loading')}
      </p>
    );
  } else if (items.length === 0) {
    content = (
      <EmptyState
        title={t('screens.emptyTitle')}
        text={canEdit ? t('screens.emptyTextEdit') : t('screens.emptyReadOnly')}
        action={connect ?? undefined}
      />
    );
  } else if (shown.length === 0) {
    content = <p className={schedule.muted}>{t('screens.groups.emptyFilter')}</p>;
  } else {
    content = (
      <ScreensTable
        items={shown}
        groups={groups}
        selected={selectedSet}
        onToggle={toggle}
        floors={floors.data?.items}
        allFloors={allFloors}
        nowIso={list.serverTime}
        canEdit={canEdit}
        canUnpair={canUnpair}
        editingId={a.editingId}
        busy={list.loading}
        onEdit={a.startEdit}
        onUnpair={a.askUnpair}
        onDelete={a.askDelete}
        onSave={a.save}
        onCancelEdit={a.cancelEdit}
      />
    );
  }

  return (
    <div ref={rootRef} className={schedule.panel}>
      {items && items.length > 0 ? (
        <div className={schedule.toolbar}>
          {connect}
          <p className={styles.summary}>{summaryText(items)}</p>
          <p className={`${schedule.muted} ${styles.note}`}>{t('screens.intro')}</p>
        </div>
      ) : null}
      <p role="status" className={message && !quiet ? schedule.status : 'sr-only'}>
        {message}
      </p>
      {/* Changes only when the set of offline screens changes, never on a plain refresh. */}
      <p role="status" aria-live="polite" className="sr-only" data-offline-note>
        {offlineNote}
      </p>
      {items && (groups.length > 0 || canEdit) ? (
        <div className={styles.filterRow}>
          {groups.length > 0 ? (
            <label>
              {t('screens.groups.filter')}
              <select value={filter} onChange={(e) => setFilter(e.target.value)}>
                <option value="">{t('screens.groups.all')}</option>
                <option value="none">{t('screens.groups.none')}</option>
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {canManage ? (
            <button
              type="button"
              className={schedule.btn}
              aria-expanded={showGroups}
              aria-controls={showGroups ? groupsId : undefined}
              onClick={() => setShowGroups((v) => !v)}
            >
              {t('screens.groups.title')}
            </button>
          ) : null}
          {canEdit && shown.length > 0 ? (
            <label className={styles.pick}>
              <input
                ref={selectAll}
                type="checkbox"
                checked={selected.length === shown.length}
                onChange={(e) => setPicked(new Set(e.target.checked ? shown.map((s) => s.id) : []))}
              />
              {t('screens.selectAll')}
            </label>
          ) : null}
        </div>
      ) : null}
      {groupList.error ? (
        <p role="alert" className={schedule.alert}>
          {t('screens.groups.loadError')}: {groupList.error}
        </p>
      ) : null}
      {canManage && showGroups ? (
        <GroupsSection
          id={groupsId}
          groups={groups}
          onStale={reloadStale}
          onChanged={(message) => {
            setStale(null);
            announce(message);
            groupList.reload();
            list.reload();
          }}
        />
      ) : null}
      {canEdit && selected.length > 0 ? (
        <BulkBar
          ids={selected}
          floors={floors.data?.items ?? []}
          allFloors={allFloors}
          groups={groups}
          canUnpair={canUnpair}
          onClear={() => {
            setPicked(new Set());
            selectAll.current?.focus();
          }}
          onStart={() => setStale(null)}
          onStale={reloadStale}
          onDone={(message) => {
            setPicked(new Set());
            announce(message);
            focusAfter(['[data-region]', '[data-connect]'], true);
            list.reload();
          }}
        />
      ) : null}
      {stale ? (
        <p role="alert" className={schedule.alert}>
          {stale}
        </p>
      ) : null}
      {loadError}
      {content}
      {a.pairing ? (
        <PairDialog
          floors={floors.data?.items}
          allFloors={allFloors}
          floorsError={floors.error}
          onReloadFloors={floors.reload}
          onClose={a.cancelPair}
          onPaired={a.paired}
        />
      ) : null}
      {a.toUnpair ? (
        <ConfirmDialog
          title={tf('screens.unpairTitle', { name: a.toUnpair.name })}
          text={t('screens.unpairText')}
          confirmLabel={t('screens.unpairYes')}
          error={a.unpairError}
          busy={a.unpairing}
          onConfirm={() => void a.confirmUnpair()}
          onCancel={a.cancelUnpair}
        >
          {a.toUnpair.mode === 'alert' ? (
            <p className={styles.alertNote}>{t('screens.unpairAlertNote')}</p>
          ) : null}
        </ConfirmDialog>
      ) : null}
      {a.toDelete ? (
        <ConfirmDialog
          title={tf('screens.confirmTitle', { name: a.toDelete.name })}
          text={t('screens.confirmText')}
          warning={t('screens.confirmWarning')}
          confirmLabel={t('screens.confirmYes')}
          error={a.deleteError}
          busy={a.deleting}
          onConfirm={() => void a.confirmDelete()}
          onCancel={a.cancelDelete}
        >
          {a.toDelete.mode === 'alert' ? (
            <p className={styles.alertNote}>{t('screens.confirmAlertNote')}</p>
          ) : null}
        </ConfirmDialog>
      ) : null}
    </div>
  );
}
