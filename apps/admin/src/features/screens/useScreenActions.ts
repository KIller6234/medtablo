import { useEffect, useState } from 'react';
import type { Screen, ScreenPatch } from '@medtablo/shared';
import { ApiError } from '../../api/errors.js';
import { deleteScreen, unpairScreen, updateScreen } from '../../api/screens.js';
import { t, tf } from '../../i18n/uk.js';
import type { EditFailure, EditValues } from './ScreenEditRow.js';
import { apiFailure } from './pairErrors.js';
import { TARGET_ALL } from './TemplateFields.js';
import { isSector, SECTORS, TARGET_CORPS, targetOf, templateOf } from './templates.js';

const isNotFound = (e: unknown) => e instanceof ApiError && e.status === 404;

interface Deps {
  /** The list as last loaded; undefined until the first load. */
  items: Screen[] | undefined;
  reload: () => void;
  announce: (text: string, opts?: { quiet?: boolean }) => void;
  focusAfter: (selectors: string[], afterReload?: boolean) => void;
}

/** Edit, disconnect and "connected" handling; the list is reloaded after every change. */
export function useScreenActions({ items, reload, announce, focusAfter }: Deps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [pairing, setPairing] = useState(false);
  const [toDelete, setToDelete] = useState<Screen | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [toUnpair, setToUnpair] = useState<Screen | null>(null);
  const [unpairError, setUnpairError] = useState<string | null>(null);
  const [unpairing, setUnpairing] = useState(false);

  // A screen removed by someone else (seen in the 20 s poll) must not leave the page stuck in an
  // edit or a confirmation of a screen that no longer exists.
  useEffect(() => {
    if (!items) return;
    const gone = (id: string | undefined) => id !== undefined && !items.some((s) => s.id === id);
    if (gone(editingId ?? undefined)) {
      setEditingId(null);
      announce(t('screens.goneElsewhere'));
      focusAfter(['[data-region]', '[data-connect]']);
    } else if (!unpairing && gone(toUnpair?.id)) {
      setToUnpair(null);
      setUnpairError(null);
      announce(t('screens.goneElsewhere'));
      focusAfter(['[data-region]', '[data-connect]']);
    } else if (!deleting && gone(toDelete?.id)) {
      setToDelete(null);
      setDeleteError(null);
      announce(t('screens.goneElsewhere'));
      focusAfter(['[data-region]', '[data-connect]']);
    }
  }, [items, editingId, toDelete, deleting, toUnpair, unpairing, announce, focusAfter]);

  const closeEditor = (s: Screen, afterReload: boolean) => {
    focusAfter([`[data-edit-screen="${s.id}"]`, '[data-region]', '[data-connect]'], afterReload);
    setEditingId(null);
  };

  async function save(s: Screen, v: EditValues): Promise<EditFailure | null> {
    const patch: ScreenPatch = {};
    if (v.name.trim() !== s.name) patch.name = v.name;
    if (v.floorId !== s.floorId) patch.floorId = v.floorId;
    const before = templateOf(s);
    if (isSector(v.template)) {
      const sector = SECTORS[v.template];
      const wanted = v.target === TARGET_ALL ? null : v.target;
      // "Every corpus" is no group: the group is null and the flag says it (ADR 0056).
      const next = wanted === TARGET_CORPS ? null : wanted;
      // The template is sent with its target when either changed; the other targets are cleared by the server in
      // the same write. A target alone would skip the access check of "all" (null), so the template goes along.
      if (v.template !== before || wanted !== targetOf(s, v.template)) {
        patch.template = v.template;
        patch[sector.field] = next;
        if (v.template === 'education') patch.eduAllBranches = wanted === TARGET_CORPS;
      }
    } else if (v.template !== before) {
      patch.template = v.template;
    }
    try {
      if (Object.keys(patch).length > 0) {
        await updateScreen(s.id, patch);
        announce(tf('screens.saved', { name: v.name.trim() }));
      } else {
        announce(t('screens.unchanged'));
      }
      closeEditor(s, true);
      reload();
      return null;
    } catch (e) {
      if (isNotFound(e)) reload();
      const f = apiFailure(e);
      return {
        message: f.message,
        ...(f.kind === 'floor' || f.kind === 'template' || f.kind === 'target'
          ? { field: f.kind }
          : {}),
      };
    }
  }

  async function confirmDelete() {
    if (!toDelete || deleting) return;
    const s = toDelete;
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteScreen(s.id);
    } catch (e) {
      // Already gone elsewhere: the same end state.
      if (!isNotFound(e)) {
        setDeleteError(apiFailure(e).message);
        setDeleting(false);
        return;
      }
    }
    setDeleting(false);
    setToDelete(null);
    announce(tf('screens.removed', { name: s.name }));
    focusAfter(['[data-region]', '[data-connect]'], true);
    reload();
  }

  async function confirmUnpair() {
    if (!toUnpair || unpairing) return;
    const s = toUnpair;
    setUnpairing(true);
    setUnpairError(null);
    try {
      await unpairScreen(s.id);
    } catch (e) {
      // Gone elsewhere: nothing left to unpair, the reload shows the truth.
      if (!isNotFound(e)) {
        setUnpairError(apiFailure(e).message);
        setUnpairing(false);
        return;
      }
    }
    setUnpairing(false);
    setToUnpair(null);
    announce(tf('screens.unpaired', { name: s.name }));
    focusAfter(['[data-region]', '[data-connect]'], true);
    reload();
  }

  return {
    toUnpair,
    unpairError,
    unpairing,
    confirmUnpair,
    askUnpair: (s: Screen) => {
      setUnpairError(null);
      setToUnpair(s);
    },
    cancelUnpair: () => {
      focusAfter([
        `[data-unpair-screen="${toUnpair?.id ?? ''}"]`,
        '[data-region]',
        '[data-connect]',
      ]);
      setToUnpair(null);
    },
    editingId,
    pairing,
    toDelete,
    deleteError,
    deleting,
    startEdit: (s: Screen) => {
      announce('');
      setEditingId(s.id);
    },
    cancelEdit: (s: Screen) => closeEditor(s, false),
    save,
    askDelete: (s: Screen) => {
      setDeleteError(null);
      setToDelete(s);
    },
    confirmDelete,
    cancelDelete: () => {
      // The focus goes back once the dialog is unmounted and the page is no longer inert.
      focusAfter([
        `[data-delete-screen="${toDelete?.id ?? ''}"]`,
        '[data-region]',
        '[data-connect]',
      ]);
      setToDelete(null);
    },
    startPair: () => {
      announce(''); // a stale message ("screen was removed...") must not greet the new dialog
      setPairing(true);
    },
    cancelPair: () => {
      focusAfter(['[data-connect]']);
      setPairing(false);
    },
    paired: (s: Screen) => {
      announce(tf('screens.paired', { name: s.name }));
      focusAfter(['[data-connect]'], true);
      setPairing(false);
      reload();
    },
  };
}
