import { useEffect, useId, useRef, type ReactNode } from 'react';
import { useFocusTrap } from '../app/hooks/useFocusTrap.js';
import { t } from '../i18n/uk.js';
import styles from './ConfirmDialog.module.css';

interface Props {
  title: string;
  text: string;
  /** Extra content under the text, e.g. a list of names. */
  children?: ReactNode;
  /** Bold last line, e.g. "This cannot be undone". */
  warning?: string;
  confirmLabel: string;
  /** Defaults to the common "Скасувати". */
  cancelLabel?: string;
  /** Error of the last attempt, shown inside the dialog. */
  error?: string | null;
  /** Informational variant: only the neutral button stays (nothing to confirm). */
  hideConfirm?: boolean;
  /** A change that loses nothing (a switch that keeps the data) is not a red button. */
  neutral?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * Modal confirmation (role=alertdialog): focus starts on the safe "cancel" button, Tab is trapped,
 * Esc cancels, the page behind is inert, focus returns to the element that opened it. `children`
 * (a list of names, say) and `warning` (a bold last line) are part of the dialog description.
 */
export function ConfirmDialog({
  title,
  text,
  children,
  warning,
  confirmLabel,
  cancelLabel,
  error,
  hideConfirm,
  neutral,
  busy,
  onConfirm,
  onCancel,
}: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const textId = useId();
  // Busy buttons are aria-disabled (not disabled), so they stay focusable and focus is never lost.
  useFocusTrap(ref, {
    initialFocus: cancelRef,
    onEscape: () => {
      if (!busy) onCancel();
    },
  });

  // The confirm button that had the focus disappears: the neutral one takes it over.
  useEffect(() => {
    if (hideConfirm) cancelRef.current?.focus();
  }, [hideConfirm]);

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
        <div id={textId} className={styles.body} aria-live="polite">
          <p className={styles.text}>{text}</p>
          {children}
          {warning ? <p className={styles.warning}>{warning}</p> : null}
        </div>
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
          {hideConfirm ? null : (
            <button
              type="button"
              className={neutral ? styles.submit : styles.danger}
              onClick={() => {
                if (!busy) onConfirm();
              }}
              aria-disabled={busy || undefined}
            >
              {confirmLabel}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
