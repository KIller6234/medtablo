import { useId } from 'react';
import { IMPORT_LIMITS, DOCTOR_LIMITS } from '@medtablo/shared';
import { t, tf } from '../../../i18n/uk.js';
import type { FlowState } from './useImportFlow.js';
import { IssueList } from './IssueList.js';
import styles from './ImportDialog.module.css';

type PreviewState = Extract<FlowState, { step: 'preview' }>;

interface Props {
  state: PreviewState;
  onToggleDelete: (on: boolean) => void;
}

/** Counts, issues and the "delete missing" switch of one server preview. */
export function ImportPreview({ state, onToggleDelete }: Props) {
  const { preview, deleteMissing, busy, error } = state;
  const { summary } = preview;
  const hintId = useId();
  // [label, count, drawn as a warning when above zero]
  const rows: [string, number, boolean][] = [
    [t('schedule.import.willAdd'), summary.add, false],
    [t('schedule.import.willUpdate'), summary.update, false],
    [t('schedule.import.unchanged'), summary.unchanged, false],
    [t('schedule.import.willRemove'), summary.remove, true],
    [t('schedule.import.errors'), summary.errors, true],
  ];
  const danger = deleteMissing && summary.remove > 0;
  return (
    <>
      <table className={styles.counts}>
        <caption>{t('schedule.import.previewCaption')}</caption>
        <thead>
          <tr>
            <th scope="col">{t('schedule.import.colAction')}</th>
            <th scope="col">{t('schedule.import.colCount')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, n, warn]) => (
            <tr key={label} className={n === 0 ? styles.zero : warn ? styles.alarm : undefined}>
              <th scope="row">{label}</th>
              <td>
                {warn && n > 0 ? <span aria-hidden="true">⚠ </span> : null}
                {n}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <IssueList
        title={t('schedule.import.errorsTitle')}
        issues={preview.errors}
        kind="error"
        total={summary.errors}
        note={
          preview.issuesTruncated
            ? tf('schedule.import.truncated', { n: IMPORT_LIMITS.issues })
            : undefined
        }
      />
      <IssueList
        title={t('schedule.import.warningsTitle')}
        issues={preview.warnings}
        kind="warning"
      />

      {summary.limitExceeded ? (
        <p role="alert" className={styles.error}>
          {tf('schedule.import.limitExceeded', { max: DOCTOR_LIMITS.perOrganization })}
        </p>
      ) : null}

      <div className={danger ? `${styles.switch} ${styles.switchDanger}` : styles.switch}>
        <label>
          <input
            type="checkbox"
            checked={deleteMissing}
            onChange={(e) => onToggleDelete(e.target.checked)}
            aria-disabled={busy ? true : undefined}
            aria-describedby={hintId}
          />
          <span>
            {t('schedule.import.deleteMissing')}
            {danger ? (
              <strong className={styles.removeCount}>
                {' '}
                <span aria-hidden="true">⚠ </span>
                {tf('schedule.import.willRemoveCount', { n: summary.remove })}
              </strong>
            ) : null}
          </span>
        </label>
        <p id={hintId} className={danger ? styles.dangerHint : styles.muted}>
          {danger
            ? tf('schedule.import.deleteMissingOn', { n: summary.remove })
            : deleteMissing
              ? t('schedule.import.deleteMissingNone')
              : t('schedule.import.deleteMissingHint')}
        </p>
      </div>
      <p className={styles.muted}>{t('schedule.import.matchHint')}</p>

      {error ? (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      ) : null}
    </>
  );
}
