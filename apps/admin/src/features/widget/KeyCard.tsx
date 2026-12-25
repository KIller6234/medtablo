import type { WidgetKeyView, WidgetSettings } from '@medtablo/shared';
import { useId, useState, type FormEvent } from 'react';
import { updateWidgetKey } from '../../api/widget.js';
import { t } from '../../i18n/uk.js';
import { Feedback, type Result } from './Feedback.js';
import schedule from '../schedule/Schedule.module.css';
import { KeyFields, sitesOf, type KeyDraft } from './KeyFields.js';
import { Heading } from './Heading.js';
import styles from './Widget.module.css';

export type KeyAction = 'regenerate' | 'revoke';

const draftOf = (k: WidgetKeyView): KeyDraft => ({
  label: k.label,
  branchId: k.branchId,
  sites: k.allowedOrigins.join('\n'),
});

/** One key: its sites and name, a new key instead of it, or revoke. */
export function KeyCard({
  item,
  branches,
  run,
  onAction,
  level,
}: {
  item: WidgetKeyView;
  branches: WidgetSettings['branches'];
  /** Runs a write and reloads; the outcome is for the caller to show. */
  run: (write: () => Promise<unknown>) => Promise<Result>;
  onAction: (action: KeyAction) => void;
  level: 3 | 4;
}) {
  const id = useId();
  const [draft, setDraft] = useState<KeyDraft>(() => draftOf(item));
  const [result, setResult] = useState<Result>(null);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setResult(null);
    setResult(
      await run(async () => {
        const stored = await updateWidgetKey(item.id, {
          label: draft.label,
          branchId: draft.branchId,
          allowedOrigins: sitesOf(draft.sites),
        });
        // The fields show what the server stored.
        setDraft(draftOf(stored));
      }),
    );
  };
  return (
    <form
      className={`${styles.form} ${styles.key}`}
      aria-labelledby={id}
      onSubmit={(e) => void save(e)}
      noValidate
    >
      <Heading level={level} id={id}>
        {item.label || t('widget.key')} (…{item.publicKey.slice(-4)})
      </Heading>
      {item.allowedOrigins.length === 0 ? (
        <p className={schedule.alert}>{t('widget.noSites')}</p>
      ) : null}
      <KeyFields
        draft={draft}
        onChange={setDraft}
        branches={branches}
        savedBranchId={item.branchId}
      />
      <div className={styles.row}>
        <button type="submit" className={schedule.primary}>
          {t('widget.save')}
        </button>
        <button type="button" className={schedule.btn} onClick={() => onAction('regenerate')}>
          {t('widget.regenerate')}
        </button>
        <button type="button" className={schedule.danger} onClick={() => onAction('revoke')}>
          {t('widget.revoke')}
        </button>
      </div>
      <Feedback result={result} />
    </form>
  );
}
