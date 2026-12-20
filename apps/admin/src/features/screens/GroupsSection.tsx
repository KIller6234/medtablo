import { useEffect, useRef, useState, type FormEvent } from 'react';
import { SCREEN_LIMITS, type ScreenGroup } from '@medtablo/shared';
import { createScreenGroup, deleteScreenGroup, renameScreenGroup } from '../../api/screens.js';
import { ApiError } from '../../api/errors.js';
import { t, tf } from '../../i18n/uk.js';
import { ConfirmDialog } from '../../ui/ConfirmDialog.js';
import schedule from '../schedule/Schedule.module.css';
import { isGone } from './pairErrors.js';
import styles from './Screens.module.css';

interface Props {
  id: string;
  groups: ScreenGroup[];
  onChanged: (message: string) => void;
  /** The group is gone (404): the parent reloads and shows the message. */
  onStale: (message: string) => void;
}

/** Names of the screen groups: add, rename, delete (the screens stay, without a group). */
export function GroupsSection({ id, groups, onChanged, onStale }: Props) {
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [toDelete, setToDelete] = useState<ScreenGroup | null>(null);

  const newName = useRef<HTMLInputElement>(null);

  async function run(change: () => Promise<unknown>, message: string): Promise<boolean> {
    if (busy) return false;
    setBusy(true);
    setError(null);
    try {
      await change();
      onChanged(message);
      return true;
    } catch (e) {
      // Not `apiFailure`: its wording for `branch_forbidden` is about floors.
      const message =
        e instanceof ApiError && e.code === 'branch_forbidden'
          ? t('screens.groups.branchForbidden')
          : e instanceof ApiError
            ? e.message
            : t('common.error');
      if (isGone(e)) {
        setToDelete(null);
        onStale(message);
      } else {
        setError(message);
      }
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function add(e: FormEvent) {
    e.preventDefault();
    const value = name.trim();
    if (!value) return setError(t('screens.groups.nameRequired'));
    if (await run(() => createScreenGroup(value), tf('screens.groups.saved', { name: value }))) {
      setName('');
    }
  }

  return (
    <section id={id} className={styles.groups} aria-label={t('screens.groups.title')}>
      <form onSubmit={(e) => void add(e)} className={styles.groupRow}>
        <label>
          {t('screens.groups.newName')}
          <input
            ref={newName}
            value={name}
            maxLength={SCREEN_LIMITS.groupNameMax}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <button type="submit" className={schedule.btn}>
          {t('screens.groups.add')}
        </button>
      </form>
      {groups.length === 0 ? (
        <p className={schedule.muted}>{t('screens.groups.empty')}</p>
      ) : (
        <ul className={styles.groupList}>
          {groups.map((g) => (
            <GroupRow
              key={g.id}
              group={g}
              onRename={(next) =>
                void run(
                  () => renameScreenGroup(g.id, next),
                  tf('screens.groups.saved', { name: next }),
                )
              }
              onDelete={() => {
                setError(null);
                setToDelete(g);
              }}
            />
          ))}
        </ul>
      )}
      {error && !toDelete ? (
        <p role="alert" className={schedule.alert}>
          {error}
        </p>
      ) : null}
      {toDelete ? (
        <ConfirmDialog
          title={tf('screens.groups.deleteTitle', { name: toDelete.name })}
          text={t('screens.groups.deleteText')}
          confirmLabel={t('screens.confirmYes')}
          error={error}
          busy={busy}
          onConfirm={() =>
            void run(
              () => deleteScreenGroup(toDelete.id),
              tf('screens.groups.deleted', { name: toDelete.name }),
            ).then((ok) => {
              if (!ok) return;
              setToDelete(null);
              // The row and its button are gone: focus the field above the list.
              setTimeout(() => newName.current?.focus(), 0);
            })
          }
          onCancel={() => setToDelete(null)}
        />
      ) : null}
    </section>
  );
}

function GroupRow({
  group,
  onRename,
  onDelete,
}: {
  group: ScreenGroup;
  onRename: (name: string) => void;
  onDelete: () => void;
}) {
  const [name, setName] = useState(group.name);
  useEffect(() => setName(group.name), [group.name]); // renamed elsewhere
  function submit(e: FormEvent) {
    e.preventDefault();
    const next = name.trim();
    if (next && next !== group.name) onRename(next);
  }
  return (
    <li>
      <form onSubmit={submit} className={styles.groupRow}>
        <input
          aria-label={tf('screens.groups.nameOf', { name: group.name })}
          value={name}
          maxLength={SCREEN_LIMITS.groupNameMax}
          onChange={(e) => setName(e.target.value)}
        />
        <button type="submit" className={schedule.btn}>
          {t('screens.save')}
        </button>
        <button
          type="button"
          className={schedule.btn}
          aria-label={tf('screens.groups.remove', { name: group.name })}
          onClick={onDelete}
        >
          {t('screens.removeShort')}
        </button>
      </form>
    </li>
  );
}
