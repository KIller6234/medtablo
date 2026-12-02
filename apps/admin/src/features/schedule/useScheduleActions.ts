import { useState } from 'react';
import type { Doctor } from '@medtablo/shared';
import { createDoctor, deleteDoctor, reorderDoctors, updateDoctor } from '../../api/doctors.js';
import { ApiError } from '../../api/errors.js';
import { t, tf } from '../../i18n/uk.js';
import type { ParsedForm } from './form.js';

export const NEW = 'new';

const messageOf = (e: unknown): string => (e instanceof ApiError ? e.message : t('common.error'));
const isNotFound = (e: unknown): boolean => e instanceof ApiError && e.status === 404;

interface Deps {
  items: Doctor[] | undefined;
  floorFilter: string;
  /** The list is being (re)loaded: its rows may not belong to `floorFilter` yet. */
  loading: boolean;
  reload: () => void;
  announce: (text: string, opts?: { quiet?: boolean }) => void;
  focusAfter: (selectors: string[], afterReload?: boolean) => void;
}

/**
 * Edit / add / delete / reorder of the doctors table. After every change the list is reloaded
 * from the server (no optimistic updates); results go to the live region, focus is restored once
 * the reloaded data is on screen.
 */
export function useScheduleActions({
  items,
  floorFilter,
  loading,
  reload,
  announce,
  focusAfter,
}: Deps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<Doctor | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [moving, setMoving] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  function startAdd() {
    announce(t('schedule.newDoctorStatus'), { quiet: true });
    setActionError(null);
    setEditingId(NEW);
  }

  function startEdit(d: Doctor) {
    announce('');
    setActionError(null);
    setEditingId(d.id);
  }

  function closeEditor(focus: string[], afterReload = false) {
    focusAfter(focus, afterReload);
    setEditingId(null);
  }

  /** Resolves with a user-facing error message, or null on success. */
  async function save(
    doctor: Doctor | undefined,
    parsed: Extract<ParsedForm, { ok: true }>,
  ): Promise<string | null> {
    try {
      if (!doctor) {
        const created = await createDoctor(parsed.create);
        announce(tf('schedule.created', { name: created.name }));
        closeEditor(['[data-add]'], true);
      } else {
        if (Object.keys(parsed.patch).length > 0) {
          const updated = await updateDoctor(doctor.id, parsed.patch);
          announce(tf('schedule.saved', { name: updated.name }));
        }
        closeEditor([`[data-edit="${doctor.id}"]`, '[data-region]'], true);
      }
      reload();
      return null;
    } catch (e) {
      if (isNotFound(e)) reload();
      return messageOf(e);
    }
  }

  function askDelete(d: Doctor) {
    setDeleteError(null);
    setToDelete(d);
  }

  async function confirmDelete() {
    if (!toDelete || deleting) return;
    const doctor = toDelete;
    const finish = () => {
      setToDelete(null);
      announce(tf('schedule.removed', { name: doctor.name }));
      // The table may be gone after the last row: fall back to "Add".
      focusAfter(['[data-region]', '[data-add]'], true);
      reload();
    };
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteDoctor(doctor.id);
      finish();
    } catch (e) {
      if (isNotFound(e))
        finish(); // already removed elsewhere: same end state
      else setDeleteError(messageOf(e));
    } finally {
      setDeleting(false);
    }
  }

  async function move(index: number, direction: 'up' | 'down') {
    // `loading`: after a floor change `items` still hold the previous floor until the reload ends.
    if (!items || moving || loading || !floorFilter) return;
    if (items.some((d) => d.floorId !== floorFilter)) return;
    const target = direction === 'up' ? index - 1 : index + 1;
    const ids = items.map((d) => d.id);
    const [movedId, otherId] = [ids[index], ids[target]];
    const moved = items[index];
    if (movedId === undefined || otherId === undefined || !moved) return;
    ids[index] = otherId;
    ids[target] = movedId;
    setMoving(true);
    setActionError(null);
    try {
      await reorderDoctors(floorFilter, ids);
      announce(tf('schedule.moved', { name: moved.name, pos: target + 1, total: ids.length }));
    } catch (e) {
      setActionError(messageOf(e));
    } finally {
      setMoving(false);
      // The edge button turns disabled: continue on the opposite arrow, then on "Edit".
      const opposite = direction === 'up' ? 'down' : 'up';
      focusAfter(
        [
          `[data-move="${movedId}:${direction}"]`,
          `[data-move="${movedId}:${opposite}"]`,
          `[data-edit="${movedId}"]`,
        ],
        true,
      );
      reload(); // also after a failure (409: the list changed under us)
    }
  }

  return {
    editingId,
    toDelete,
    deleteError,
    deleting,
    moving,
    actionError,
    startAdd,
    startEdit,
    closeEditor,
    cancelDelete: () => setToDelete(null),
    askDelete,
    confirmDelete,
    save,
    move,
  };
}
