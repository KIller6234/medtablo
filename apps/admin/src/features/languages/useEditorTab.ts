import { useCallback, useRef, useState } from 'react';
import { lt } from './messages.js';
import { useSaveFlow } from './useSaveFlow.js';

/**
 * What every editor tab shares: the save flow, per-field errors (`key` -> message, key = string
 * key or `rowId:field`), the 409 reload that keeps the drafts and then puts the focus on the save
 * button, and a ref of the field to focus after the next render.
 */
export function useEditorTab(reloadData: () => Promise<boolean>) {
  const flow = useSaveFlow();
  const [errors, setErrors] = useState<ReadonlyMap<string, string>>(new Map());
  const [reloading, setReloading] = useState(false);
  const saveRef = useRef<HTMLButtonElement>(null);
  const focusKey = useRef<string | null>(null);

  const clearError = useCallback((key: string) => {
    setErrors((prev) => {
      if (!prev.has(key)) return prev;
      const next = new Map(prev);
      next.delete(key);
      return next;
    });
  }, []);

  const { setProblem, announce } = flow; // both stable (state setter, memoised callback)
  const reloadKeepingDrafts = useCallback(async () => {
    setReloading(true);
    setProblem(null);
    const ok = await reloadData();
    setReloading(false);
    announce(ok ? lt('save.reloaded') : lt('save.reloadFailed'));
    // The reload button disappears with the 409 block: the next step is "save again".
    saveRef.current?.focus();
  }, [setProblem, announce, reloadData]);

  const canSubmit = (changes: number) => changes > 0 && !flow.busyRef.current && !flow.waiting;

  return {
    flow,
    errors,
    setErrors,
    clearError,
    reloading,
    reloadKeepingDrafts,
    saveRef,
    focusKey,
    canSubmit,
  };
}
