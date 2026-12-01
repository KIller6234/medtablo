import type { ReactNode } from 'react';
import styles from './Schedule.module.css';

interface Props {
  id: string;
  label: string;
  error: string | undefined;
  className?: string;
  children: ReactNode;
}

/** Visible label + control + a text hint under it when the value is invalid (not colour only). */
export function EditField({ id, label, error, className, children }: Props) {
  return (
    <div className={`${styles.editField} ${className ?? ''}`}>
      <label htmlFor={id}>{label}</label>
      {children}
      {error ? (
        // Read through aria-describedby; the summary alert announces it once.
        <span id={`${id}-err`} className={styles.fieldError} aria-hidden="true">
          {error}
        </span>
      ) : null}
    </div>
  );
}

/** aria props of a control: `aria-describedby` only when it is invalid and has its own message. */
export const fieldAria = (id: string, error: string | undefined) =>
  error ? { 'aria-invalid': true, 'aria-describedby': `${id}-err` } : {};
