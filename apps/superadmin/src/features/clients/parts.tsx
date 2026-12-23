// Small building blocks of the client screens: labelled fields, the load state and the dialog every
// change goes through (it asks for the reason).
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import { t } from '../../i18n/uk.js';
import styles from './clients.module.css';
import { errorText } from './hooks.js';

export function Field({
  label,
  error,
  hint,
  required = false,
  invalid = false,
  alert = false,
  children,
}: {
  label: string;
  error?: string | undefined;
  hint?: string;
  /** Marks the label with a star (drawn by the stylesheet, so the name of the control stays the label). */
  required?: boolean;
  /** The control is wrong although the message is shown at another field. */
  invalid?: boolean;
  /** The error is announced as soon as it appears (a result of pressing a button). */
  alert?: boolean;
  /** Gets the attributes the control needs. */
  children: (attrs: {
    id: string;
    'aria-invalid'?: true;
    'aria-describedby'?: string;
  }) => ReactNode;
}) {
  const id = useId();
  const described = [error ? `${id}-error` : '', hint ? `${id}-hint` : ''].join(' ').trim();
  return (
    <div className={styles.field}>
      <label htmlFor={id} {...(required ? { 'data-required': '' } : {})}>
        {label}
      </label>
      {children({
        id,
        ...(error || invalid ? { 'aria-invalid': true as const } : {}),
        ...(described ? { 'aria-describedby': described } : {}),
      })}
      {hint ? (
        <span id={`${id}-hint`} className={styles.hint}>
          {hint}
        </span>
      ) : null}
      {error ? (
        <span id={`${id}-error`} className={styles.error} {...(alert ? { role: 'alert' } : {})}>
          {error}
        </span>
      ) : null}
    </div>
  );
}

export function LoadState({ error, retry }: { error: string | undefined; retry: () => void }) {
  if (!error) {
    return (
      <p role="status" className={styles.loading}>
        {t('clients.loading')}
      </p>
    );
  }
  return (
    <div className={styles.failure}>
      <p role="alert" className={styles.error}>
        {error}
      </p>
      <button type="button" className={styles.button} onClick={retry}>
        {t('clients.reload')}
      </button>
    </div>
  );
}

/** Focuses the first control marked invalid, after the errors are on the page. */
export function focusInvalid(form: HTMLElement | null): void {
  requestAnimationFrame(() => form?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
}

export function ActionDialog({
  title,
  submitLabel,
  reasonLabel,
  missingReason,
  describedBy,
  danger = false,
  onSubmit,
  onClose,
  children,
}: {
  /** An action that cannot be undone from the screen. */
  danger?: boolean;
  title: string;
  submitLabel?: string;
  reasonLabel?: string;
  missingReason?: string;
  /** Id of the paragraph that explains the consequences of the action. */
  describedBy?: string;
  /** Returns false when the own fields are wrong (nothing is sent, the dialog stays). */
  onSubmit: (reason: string) => Promise<void> | false;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const opener = useRef(document.activeElement);
  const titleId = useId();
  const errorId = useId();
  const [reason, setReason] = useState('');
  const [noReason, setNoReason] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    const dialog = ref.current!;
    // jsdom has no showModal; browsers give the focus trap and Esc with it.
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    dialog.querySelector<HTMLElement>('input, select, textarea')?.focus();
    const previous = opener.current;
    return () => {
      if (typeof dialog.close === 'function') dialog.close();
      // The control that opened the dialog may be gone by now (a row that changed state): the
      // heading of the page is the next best place, never the document.
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
      else document.querySelector<HTMLElement>('main h2[tabindex="-1"], h1')?.focus();
    };
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pending) return;
    setFailure(null);
    const missing = !reason.trim();
    setNoReason(missing);
    if (missing) return focusInvalid(form.current);
    const sending = onSubmit(reason.trim());
    if (sending === false) return focusInvalid(form.current);
    setPending(true);
    try {
      await sending;
      onClose();
    } catch (err) {
      setFailure(errorText(err));
      setPending(false);
    }
  }

  return (
    <dialog
      ref={ref}
      className={styles.dialog}
      aria-labelledby={titleId}
      {...(describedBy ? { 'aria-describedby': describedBy } : {})}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <form ref={form} onSubmit={(e) => void submit(e)} noValidate className={styles.stack}>
        <h3 id={titleId}>{title}</h3>
        {children}
        <Field label={reasonLabel ?? t('clients.field.reason')}>
          {(attrs) => (
            <textarea
              {...attrs}
              aria-invalid={noReason || undefined}
              {...(noReason || failure ? { 'aria-describedby': errorId } : {})}
              rows={2}
              maxLength={500}
              required
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          )}
        </Field>
        {noReason || failure ? (
          <p id={errorId} role="alert" className={styles.error}>
            {noReason ? (missingReason ?? t('clients.error.reason')) : failure}
          </p>
        ) : null}
        <div className={styles.row}>
          <button
            type="submit"
            className={danger ? styles.danger : styles.primary}
            aria-disabled={pending}
          >
            {pending ? t('clients.dialog.pending') : (submitLabel ?? t('clients.dialog.save'))}
          </button>
          <button type="button" className={styles.button} onClick={onClose}>
            {t('clients.dialog.cancel')}
          </button>
        </div>
      </form>
    </dialog>
  );
}

/**
 * A table that may scroll sideways on a narrow window, reachable by keyboard. The name comes from a
 * caption (one source for the table and the scrolling region). With `cards` a narrow window shows each
 * row as a small card: the column titles are copied into `data-label` of the cells and printed before
 * the value by the stylesheet.
 */
export function TableBox({
  label,
  cards = false,
  children,
}: {
  label: string;
  cards?: boolean;
  children: ReactNode;
}) {
  const captionId = useId();
  const table = useRef<HTMLTableElement>(null);
  useLayoutEffect(() => {
    if (!cards || !table.current) return;
    const titles = [...table.current.querySelectorAll('thead th')].map((th) =>
      th.hasAttribute('data-tick') ? '' : (th.textContent?.trim() ?? ''),
    );
    for (const row of table.current.querySelectorAll('tbody tr, tfoot tr')) {
      // A cell that spans columns (the "Total" header of a footer) moves the next ones along.
      let column = 0;
      for (const cell of row.children) {
        if (cell.tagName === 'TD' && titles[column])
          cell.setAttribute('data-label', titles[column]!);
        column += Number(cell.getAttribute('colspan') ?? 1);
      }
    }
  });
  return (
    <div
      className={`${styles.scroll} ${cards ? styles.cardsBox : ''}`}
      role="region"
      aria-labelledby={captionId}
      tabIndex={0}
    >
      <table ref={table} className={`${styles.table} ${cards ? styles.cardsTable : ''}`}>
        <caption id={captionId} className={styles.visuallyHidden}>
          {label}
        </caption>
        {children}
      </table>
    </div>
  );
}
