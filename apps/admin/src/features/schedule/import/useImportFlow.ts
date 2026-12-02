import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  DoctorImportPreview,
  DoctorImportResult,
  ImportIssue,
  ImportRow,
} from '@medtablo/shared';
import { commitImport, previewImport } from '../../../api/doctorImport.js';
import { ApiError } from '../../../api/errors.js';
import { t } from '../../../i18n/uk.js';
import type { FileErrorCode } from '../excel/errors.js';

export type FlowState =
  | { step: 'reading' }
  | { step: 'fileError'; code: FileErrorCode }
  | { step: 'parseErrors'; errors: ImportIssue[]; truncated: boolean }
  | {
      step: 'preview';
      rows: ImportRow[];
      preview: DoctorImportPreview;
      deleteMissing: boolean;
      /** Waiting for the confirmation of "delete missing" (the preview with names is loaded). */
      pendingDelete: DoctorImportPreview | null;
      /** 'check' = asking the server for a preview, 'commit' = writing. */
      busy: 'check' | 'commit' | null;
      error: string | null;
    }
  | { step: 'failed'; message: string };

const messageOf = (e: unknown): string => (e instanceof ApiError ? e.message : t('common.error'));

/**
 * File -> rows (lazy Excel chunk) -> server preview -> confirm -> commit. Everything the server
 * says is shown as is; nothing is written before the user presses "Імпортувати".
 */
export function useImportFlow(file: File, onDone: (r: DoctorImportResult) => void) {
  const [state, setState] = useState<FlowState>({ step: 'reading' });
  const alive = useRef(true);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  const set = useCallback((s: FlowState | ((prev: FlowState) => FlowState)) => {
    if (alive.current) setState(s);
  }, []);

  useEffect(() => {
    alive.current = true;
    void (async () => {
      try {
        const { readScheduleFile } = await import('../excel/readSheet.js');
        const read = await readScheduleFile(file);
        if (!read.ok) return set({ step: 'fileError', code: read.error.code });
        const { rows, errors, errorsTruncated } = read.result;
        if (errors.length > 0) {
          return set({ step: 'parseErrors', errors, truncated: errorsTruncated });
        }
        const preview = await previewImport(rows, false);
        set({
          step: 'preview',
          rows,
          preview,
          deleteMissing: false,
          pendingDelete: null,
          busy: null,
          error: null,
        });
      } catch (e) {
        set({ step: 'failed', message: messageOf(e) });
      }
    })();
    return () => {
      alive.current = false;
    };
  }, [file, set]);

  const patch = (p: Partial<Extract<FlowState, { step: 'preview' }>>) =>
    set((s) => (s.step === 'preview' ? { ...s, ...p } : s));

  /**
   * Ticking the box loads the preview WITH deletions. When something would be deleted, the
   * confirmation dialog shows the names; when nothing would, there is nothing to confirm.
   */
  async function askDeleteMissing() {
    if (state.step !== 'preview' || state.busy) return;
    patch({ busy: 'check', error: null });
    try {
      const withDelete = await previewImport(state.rows, true);
      if (withDelete.summary.remove === 0) {
        patch({ busy: null, deleteMissing: true, preview: withDelete });
      } else {
        patch({ busy: null, pendingDelete: withDelete });
      }
    } catch (e) {
      patch({ busy: null, error: messageOf(e) });
    }
  }

  function confirmDeleteMissing() {
    if (state.step !== 'preview' || !state.pendingDelete) return;
    patch({ deleteMissing: true, preview: state.pendingDelete, pendingDelete: null });
  }

  /** Cancelling the first confirmation just closes it; cancelling a RE-confirmation switches off. */
  function cancelDeleteMissing() {
    if (state.step !== 'preview') return;
    patch({ pendingDelete: null });
    if (state.deleteMissing) void disableDeleteMissing(true);
  }

  async function disableDeleteMissing(force = false) {
    if (state.step !== 'preview' || (state.busy && !force)) return;
    patch({ busy: 'check', error: null });
    try {
      const preview = await previewImport(state.rows, false);
      patch({ busy: null, deleteMissing: false, preview });
    } catch (e) {
      patch({ busy: null, error: messageOf(e) });
    }
  }

  async function submit() {
    if (state.step !== 'preview' || state.busy) return;
    const { rows, deleteMissing, preview } = state;
    if (preview.summary.errors > 0 || preview.summary.limitExceeded) return;
    patch({ busy: 'commit', error: null });
    try {
      const result = await commitImport(rows, deleteMissing, preview.previewToken);
      if (alive.current) onDoneRef.current(result);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'import_stale') {
        await recheckAfterStale(rows, deleteMissing, preview.summary.remove);
        return;
      }
      patch({ busy: null, error: messageOf(e) });
    }
  }

  /**
   * The schedule changed under the preview: plan again. If deletions were confirmed and the number
   * of doctors to delete is now different, the confirmation is asked again with the new names.
   */
  async function recheckAfterStale(rows: ImportRow[], deleteMissing: boolean, confirmed: number) {
    try {
      const fresh = await previewImport(rows, deleteMissing);
      const reconfirm =
        deleteMissing && fresh.summary.remove > 0 && fresh.summary.remove !== confirmed;
      patch({
        busy: null,
        preview: fresh,
        error: t('schedule.import.stale'),
        ...(reconfirm ? { pendingDelete: fresh } : {}),
      });
    } catch (e) {
      patch({ busy: null, error: messageOf(e) });
    }
  }

  return {
    state,
    askDeleteMissing,
    confirmDeleteMissing,
    cancelDeleteMissing,
    disableDeleteMissing,
    submit,
  };
}
