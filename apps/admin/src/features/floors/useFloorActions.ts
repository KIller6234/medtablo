import { useState } from 'react';
import type { Floor } from '@medtablo/shared';
import { createFloor, deleteFloor, updateFloor } from '../../api/floors.js';
import { ApiError } from '../../api/errors.js';
import { t, tf } from '../../i18n/uk.js';
import type { ParsedForm } from './form.js';
import { inUseMessage, inUseText } from './labels.js';
import type { SaveFailure } from './useFloorEditForm.js';

export const NEW = 'new';

const isNotFound = (e: unknown): boolean => e instanceof ApiError && e.status === 404;
const messageOf = (e: unknown): string => (e instanceof ApiError ? e.message : t('common.error'));

function saveFailure(e: unknown): SaveFailure {
  if (e instanceof ApiError) {
    if (e.code === 'floor_number_taken') {
      return { message: t('floors.numberTaken'), field: 'number' };
    }
    if (e.code === 'floor_limit') return { message: t('floors.limit') };
  }
  return { message: messageOf(e) };
}

interface Deps {
  reload: () => void;
  announce: (text: string, opts?: { quiet?: boolean }) => void;
  focusAfter: (selectors: string[], afterReload?: boolean) => void;
}

/** Add / edit / delete of the floors table; the list is reloaded from the server after each change. */
export function useFloorActions({ reload, announce, focusAfter }: Deps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<Floor | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  /** Why the floor cannot be deleted (known up front, or reported by the server in a race). */
  const [blocked, setBlocked] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  function startAdd() {
    announce(t('floors.newStatus'), { quiet: true });
    setEditingId(NEW);
  }

  function startEdit(f: Floor) {
    announce('');
    setEditingId(f.id);
  }

  function closeEditor(focus: string[], afterReload = false) {
    focusAfter(focus, afterReload);
    setEditingId(null);
  }

  /** Resolves with a failure, or null on success. */
  async function save(
    floor: Floor | undefined,
    parsed: Extract<ParsedForm, { ok: true }>,
  ): Promise<SaveFailure | null> {
    try {
      if (!floor) {
        const created = await createFloor(parsed.create);
        announce(tf('floors.created', { n: created.number }));
        closeEditor(['[data-add]'], true);
      } else {
        if (Object.keys(parsed.patch).length > 0) {
          const updated = await updateFloor(floor.id, parsed.patch);
          announce(tf('floors.saved', { n: updated.number }));
        } else {
          announce(t('floors.unchanged'));
        }
        closeEditor([`[data-edit-floor="${floor.id}"]`, '[data-region]'], true);
      }
      reload();
      return null;
    } catch (e) {
      if (isNotFound(e)) reload();
      return saveFailure(e);
    }
  }

  function askDelete(f: Floor) {
    setDeleteError(null);
    setBlocked(f.doctors + f.screens > 0 ? inUseText(f.doctors, f.screens) : null);
    setToDelete(f);
  }

  async function confirmDelete() {
    if (!toDelete || deleting) return;
    const floor = toDelete;
    const finish = () => {
      setToDelete(null);
      announce(tf('floors.removed', { n: floor.number }));
      // The table may be gone after the last row: fall back to "Add".
      focusAfter(['[data-region]', '[data-add]'], true);
      reload();
    };
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteFloor(floor.id);
      finish();
    } catch (e) {
      if (isNotFound(e)) {
        finish(); // already removed elsewhere: same end state
      } else if (e instanceof ApiError && e.code === 'floor_in_use') {
        setBlocked(inUseMessage(e));
        reload(); // the counters in the table were stale
      } else {
        setDeleteError(messageOf(e));
      }
    } finally {
      setDeleting(false);
    }
  }

  function cancelDelete() {
    // Focus goes back to the row's delete button once the dialog is unmounted and the page is
    // no longer inert (a focus() call on an inert element is ignored).
    focusAfter([`[data-delete-floor="${toDelete?.id ?? ''}"]`, '[data-region]', '[data-add]']);
    setToDelete(null);
  }

  return {
    editingId,
    toDelete,
    deleteError,
    blocked,
    deleting,
    startAdd,
    startEdit,
    closeEditor,
    askDelete,
    cancelDelete,
    confirmDelete,
    save,
  };
}
