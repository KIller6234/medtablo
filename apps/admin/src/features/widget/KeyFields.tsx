import { WIDGET_LIMITS, type WidgetSettings } from '@medtablo/shared';
import { useId } from 'react';
import { t } from '../../i18n/uk.js';
import schedule from '../schedule/Schedule.module.css';
import styles from './Widget.module.css';

export interface KeyDraft {
  label: string;
  branchId: string | null;
  /** One site per line, as typed. */
  sites: string;
}

export const sitesOf = (text: string): string[] =>
  text
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);

/** Name, sites and (with several branches) the branch of a key. */
export function KeyFields({
  draft,
  onChange,
  branches,
  savedBranchId = null,
}: {
  draft: KeyDraft;
  onChange: (next: KeyDraft) => void;
  branches: WidgetSettings['branches'];
  /** The stored branch of an existing key: it may have left the access. */
  savedBranchId?: string | null;
}) {
  const id = useId();
  const outside = (branch: string | null) =>
    branch !== null && !branches.some((b) => b.id === branch);
  return (
    <>
      <div className={styles.field}>
        <label htmlFor={`${id}-label`}>{t('widget.label')}</label>
        <input
          id={`${id}-label`}
          value={draft.label}
          maxLength={WIDGET_LIMITS.label}
          onChange={(e) => onChange({ ...draft, label: e.target.value })}
        />
      </div>
      <div className={styles.field}>
        <label htmlFor={`${id}-sites`}>{t('widget.sites')}</label>
        <textarea
          id={`${id}-sites`}
          rows={3}
          value={draft.sites}
          aria-describedby={`${id}-hint`}
          onChange={(e) => onChange({ ...draft, sites: e.target.value })}
        />
        <span id={`${id}-hint`} className={schedule.muted}>
          {t('widget.sitesHint')}
        </span>
      </div>
      {branches.length > 1 || outside(savedBranchId) ? (
        <div className={styles.field}>
          <label htmlFor={`${id}-branch`}>{t('widget.branch')}</label>
          <select
            id={`${id}-branch`}
            value={draft.branchId ?? ''}
            onChange={(e) => onChange({ ...draft, branchId: e.target.value || null })}
          >
            <option value="">{t('widget.allBranches')}</option>
            {outside(draft.branchId) ? (
              <option value={draft.branchId ?? ''}>{t('widget.branchOutside')}</option>
            ) : null}
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </div>
      ) : null}
    </>
  );
}
