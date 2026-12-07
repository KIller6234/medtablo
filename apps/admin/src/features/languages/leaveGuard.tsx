import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { registerLeaveGuard } from '../../app/router.js';
import { ConfirmDialog } from '../../ui/ConfirmDialog.js';
import { lt } from './messages.js';

/**
 * Unsaved-changes guard: closing the tab/page (browser prompt), following any admin link or the
 * browser's back/forward (the router refuses the hash change first and keeps history intact), and
 * `confirmLeave(action)` for in-page moves (tab switch). "Stay" is the safe default button.
 */
export function useLeaveGuard(dirty: boolean): {
  confirmLeave: (action: () => void) => void;
  dialog: ReactNode;
} {
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const [pending, setPending] = useState<{ run: () => void } | null>(null);

  useEffect(() => {
    if (!dirty) return;
    const onUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [dirty]);

  useEffect(
    () =>
      registerLeaveGuard((_next, proceed) => {
        if (!dirtyRef.current) return true;
        setPending({ run: proceed });
        return false;
      }),
    [],
  );

  const confirmLeave = useCallback((action: () => void) => {
    if (dirtyRef.current) setPending({ run: action });
    else action();
  }, []);

  const dialog = pending ? (
    <ConfirmDialog
      title={lt('guard.title')}
      text={lt('guard.text')}
      confirmLabel={lt('guard.leave')}
      cancelLabel={lt('guard.stay')}
      onCancel={() => setPending(null)}
      onConfirm={() => {
        const p = pending;
        setPending(null);
        p.run();
      }}
    />
  ) : null;

  return { confirmLeave, dialog };
}
