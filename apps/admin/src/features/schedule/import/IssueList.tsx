import { useId } from 'react';
import type { ImportIssue } from '@medtablo/shared';
import { tf } from '../../../i18n/uk.js';
import styles from './ImportDialog.module.css';

interface Props {
  title: string;
  issues: ImportIssue[];
  kind: 'error' | 'warning';
  /** Real number of problems when the list is cut (defaults to the list length). */
  total?: number | undefined;
  note?: string | undefined;
}

/**
 * A titled, scrollable list of issues. The list is a focusable labelled region (keyboard users can
 * scroll it). Only the short count of errors is a live alert, never the whole list.
 */
export function IssueList({ title, issues, kind, total, note }: Props) {
  const titleId = useId();
  if (issues.length === 0) return null;
  const isError = kind === 'error';
  return (
    <div className={isError ? styles.errorBox : styles.warnBox}>
      <h3 id={titleId} className={styles.listTitle}>
        <span aria-hidden="true">⚠ </span>
        {title}
      </h3>
      {isError ? (
        <p role="alert" className={styles.errorCount}>
          {tf('schedule.import.errorsCount', { n: total ?? issues.length })}
        </p>
      ) : null}
      <div role="region" aria-labelledby={titleId} tabIndex={0} className={styles.issueScroll}>
        <ul className={styles.issues}>
          {issues.map((i, n) => (
            <li key={`${i.row ?? 'x'}-${i.code}-${n}`}>{i.message}</li>
          ))}
        </ul>
      </div>
      {note ? <p className={styles.muted}>{note}</p> : null}
    </div>
  );
}
