import { useEffect, useId, useState, type ReactNode } from 'react';
import { ApiError } from '../../api/errors.js';
import { t, tf } from '../../i18n/uk.js';
import styles from './Education.module.css';

export interface FieldError {
  name: string;
  message: string;
}

const FIELD_OF_CODE: Readonly<Record<string, string>> = {
  group_exists: 'name',
  lesson_overlap: 'lessonNumber',
  substitution_inside_pair: 'lessonNumber',
  venue_exists: 'name',
  section_exists: 'name',
  event_exists: 'title',
  end_required: 'endTime',
  show_exists: 'startTime',
  session_not_on_date: 'date',
  stop_exists: 'name',
  route_exists: 'name',
  departure_exists: 'time',
  departure_not_on_date: 'date',
};

/** Which input a refused request is about: a validation path, or a known code of the product. */
function fieldOf(e: ApiError): string | null {
  if (FIELD_OF_CODE[e.code]) return FIELD_OF_CODE[e.code]!;
  if (e.code === 'validation_error' && Array.isArray(e.details)) {
    const first = e.details[0] as { path?: unknown } | undefined;
    if (first && typeof first.path === 'string') {
      // An own field keeps its whole path (`extra.x_price`): every one has its own input.
      return first.path.startsWith('extra.') ? first.path : (first.path.split('.')[0] ?? null);
    }
  }
  return null;
}

/**
 * Runs one action at a time. `message` is for a live region, `error` for an alert, `fieldError` sits at the
 * input it is about (the first invalid input gets the focus).
 */
export function useRun() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<FieldError | null>(null);
  const [message, setMessage] = useState('');
  useEffect(() => {
    if (!fieldError) return;
    const input = document.querySelector<HTMLElement>('[aria-invalid="true"]');
    if (input) {
      input.focus();
      return;
    }
    // No mounted input carries this error (a field the form does not show): say it as a general error.
    setError(fieldError.message);
    setFieldError(null);
  }, [fieldError]);
  async function run<T>(job: () => Promise<T>, done?: string): Promise<{ value: T } | undefined> {
    if (busy) return undefined;
    setBusy(true);
    setError(null);
    setFieldError(null);
    setMessage(t('education.working'));
    try {
      const out = await job();
      setMessage(done ?? t('education.saved'));
      return { value: out };
    } catch (e) {
      setMessage('');
      if (e instanceof ApiError) {
        const name = fieldOf(e);
        if (name) setFieldError({ name, message: e.message });
        else setError(e.message);
      } else {
        setError(t('common.error'));
      }
      return undefined;
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, fieldError, message, run };
}

/** Moves the focus to the heading of the section (after a removal the clicked row is gone). */
export const focusHeading = () =>
  queueMicrotask(() => document.querySelector<HTMLElement>('[data-edu-heading]')?.focus());

export function Feedback({ error, message }: { error: string | null; message: string }) {
  return (
    <>
      <p role="status" className={styles.status}>
        {message}
      </p>
      {error ? (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      ) : null}
    </>
  );
}

export function Card({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <section className={styles.card} aria-label={title}>
      <h2 tabIndex={-1} data-edu-heading="">
        {title}
      </h2>
      {hint ? <p className={styles.hint}>{hint}</p> : null}
      {children}
    </section>
  );
}

export interface FieldA11y {
  'aria-invalid'?: true;
  'aria-describedby'?: string;
}

export function Field({
  label,
  name,
  error,
  forId,
  children,
}: {
  label: string;
  /** The id of the input when it has its own (the file input of the import). */
  forId?: string;
  /** The key a refused request names (see `fieldOf`). */
  name?: string;
  error?: FieldError | null;
  children: (id: string, a11y: FieldA11y) => ReactNode;
}) {
  const generated = useId();
  const id = forId ?? generated;
  const mine = name !== undefined && error?.name === name ? error : null;
  const errId = `${id}-err`;
  return (
    <div className={styles.field}>
      <label htmlFor={id}>{label}</label>
      {children(id, mine ? { 'aria-invalid': true, 'aria-describedby': errId } : {})}
      {mine ? (
        <p id={errId} role="alert" className={styles.error}>
          {mine.message}
        </p>
      ) : null}
    </div>
  );
}

/** A table that may be wider than the screen: a focusable named region (it scrolls from the keyboard). */
export function TableWrap({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div
      className={styles.tableWrap}
      role="region"
      aria-label={tf('education.tableOf', { name: label })}
      tabIndex={0}
    >
      {children}
    </div>
  );
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
/** 2026-12-23 -> 23.12.2026 (the date format of the clinic). */
export function dateText(iso: string): string {
  const m = DATE_RE.exec(iso);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : iso;
}

export const weekdayName = (d: number) => t(`education.weekdays.d${d}` as 'education.weekdays.d1');
export const weekName = (w: 'all' | 'odd' | 'even') => t(`education.week.${w}`);
