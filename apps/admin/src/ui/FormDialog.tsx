import { useId, useRef, type FormEvent, type ReactNode } from 'react';
import { useFocusTrap } from '../app/hooks/useFocusTrap.js';
import { t } from '../i18n/uk.js';
import styles from './ConfirmDialog.module.css';

interface Props {
  title: string;
  submitLabel: string;
  error?: string | null;
  busy?: boolean;
  onSubmit: () => void;
  onCancel: () => void;
  /** The fields; the first input gets the focus. */
  children: ReactNode;
}

/** Modal form: same behaviour as ConfirmDialog (trapped focus, Esc, focus returned on close). */
export function FormDialog({
  title,
  submitLabel,
  error,
  busy,
  onSubmit,
  onCancel,
  children,
}: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const first = useRef<HTMLElement | null>(null);
  const titleId = useId();
  // Resolved during the commit, before the focus trap's effect reads it.
  const form = (node: HTMLFormElement | null) => {
    first.current = node?.querySelector<HTMLElement>('input, select') ?? null;
  };
  const cancel = () => {
    if (!busy) onCancel();
  };
  useFocusTrap(ref, { initialFocus: first, onEscape: cancel });

  return (
    <div className={styles.overlay}>
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={styles.dialog}
      >
        <h2 id={titleId} className={styles.title}>
          {title}
        </h2>
        <form
          ref={form}
          noValidate
          className={styles.body}
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            if (!busy) onSubmit();
          }}
        >
          {children}
          {error ? (
            <p role="alert" className={styles.error}>
              {error}
            </p>
          ) : null}
          <div className={styles.actions}>
            <button
              type="button"
              className={styles.cancel}
              onClick={cancel}
              aria-disabled={busy || undefined}
            >
              {t('common.cancel')}
            </button>
            <button type="submit" className={styles.submit} aria-disabled={busy || undefined}>
              {submitLabel}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
