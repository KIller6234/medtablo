import type { BranchOption, Role } from '@medtablo/shared';
import { useId } from 'react';
import { t } from '../../i18n/uk.js';
import schedule from '../schedule/Schedule.module.css';
import styles from './Users.module.css';

/** The branches of the clinic as loaded; `items` is undefined until the first success. */
export interface BranchList {
  items: BranchOption[] | undefined;
  error: string | null;
  reload: () => void;
}

export function BranchLoadError({ list }: { list: BranchList }) {
  return (
    <div role="alert" className={schedule.alert}>
      <p>
        {t('users.branchesError')}: {list.error}
      </p>
      <button type="button" className={schedule.btn} onClick={list.reload}>
        {t('users.retry')}
      </button>
    </div>
  );
}

/** The branch choice of a new account: loading, failure with retry, or the checkboxes. */
export function BranchField({
  list,
  value,
  onValue,
}: {
  list: BranchList;
  value: readonly string[];
  onValue: (ids: string[]) => void;
}) {
  if (!list.items) {
    return list.error ? (
      <BranchLoadError list={list} />
    ) : (
      <p role="status" className={styles.hint}>
        {t('users.branchesLoading')}
      </p>
    );
  }
  return list.items.length > 1 ? (
    <BranchPicker branches={list.items} value={value} onValue={onValue} />
  ) : null;
}

/** Only an editor or a viewer can be limited to branches (КК-6). */
export const canBeLimited = (role: Role): boolean => role === 'editor' || role === 'viewer';

/** What the list of an account means, in words. */
export function branchSummary(ids: readonly string[], branches: readonly BranchOption[]): string {
  if (ids.length === 0) return t('users.branchesAll');
  const names = branches.filter((b) => ids.includes(b.id)).map((b) => b.name);
  return names.length > 0 ? names.join(', ') : t('users.branchesNone');
}

export function BranchPicker({
  branches,
  value,
  onValue,
}: {
  branches: readonly BranchOption[];
  value: readonly string[];
  onValue: (ids: string[]) => void;
}) {
  const hintId = useId();
  return (
    <fieldset className={styles.branches} aria-describedby={hintId}>
      <legend>{t('users.branchesLegend')}</legend>
      <p id={hintId} className={styles.hint}>
        {t('users.branchesHint')}
      </p>
      {branches.map((b) => (
        <label key={b.id} className={styles.check}>
          <input
            type="checkbox"
            checked={value.includes(b.id)}
            onChange={(e) =>
              onValue(e.target.checked ? [...value, b.id] : value.filter((id) => id !== b.id))
            }
          />
          <span>{b.name}</span>
        </label>
      ))}
    </fieldset>
  );
}
