import { useEffect, useId, useRef } from 'react';
import { t } from '../i18n/uk.js';
import styles from './ConfirmDialog.module.css';

interface Props {
  title: string;
  text: string;
  confirmLabel: string;
  /** Defaults to the common "Скасувати". */
  cancelLabel?: string;
  /** Error of the last attempt, shown inside the dialog. */
  error?: string | null;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

// Busy buttons are aria-disabled (not disabled), so they stay focusable and focus is never lost.
const FOCUSABLE = 'button';

/**
 * Modal confirmation (role=alertdialog): focus starts on the safe "cancel" button, Tab is trapped,
 * Esc cancels, focus returns to the element that opened it.
 */
export function ConfirmDialog({
  title,
  text,
  confirmLabel,
  cancelLabel,
  error,
  busy,
  onConfirm,
  onCancel,
}: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const textId = useId();

  const busyRef = useRef(busy);
  busyRef.current = busy;
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    cancelRef.current?.focus();
    // On the document, so Esc and the Tab trap work wherever the focus happens to be.
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        if (!busyRef.current) onCancelRef.current();
        return;
      }
      if (e.key !== 'Tab') return;
      const items = Array.from(ref.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []);
      const first = items[0];
      const last = items[items.length - 1];
      if (!first || !last) return;
      const active = document.activeElement;
      if (!ref.current?.contains(active)) {
        e.preventDefault();
        first.focus();
      } else if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      if (opener?.isConnected) opener.focus();
    };
  }, []);

  return (
    <div className={styles.overlay}>
      <div
        ref={ref}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={textId}
        className={styles.dialog}
      >
        <h2 id={titleId} className={styles.title}>
          {title}
        </h2>
        <p id={textId} className={styles.text}>
          {text}
        </p>
        {error ? (
          <p role="alert" className={styles.error}>
            {error}
          </p>
        ) : null}
        <div className={styles.actions}>
          <button
            type="button"
            ref={cancelRef}
            className={styles.cancel}
            onClick={() => {
              if (!busy) onCancel();
            }}
            aria-disabled={busy || undefined}
          >
            {cancelLabel ?? t('common.cancel')}
          </button>
          <button
            type="button"
            className={styles.danger}
            onClick={() => {
              if (!busy) onConfirm();
            }}
            aria-disabled={busy || undefined}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
