import { useState } from 'react';
import { saveCustomFields, type EduCustomField } from '../../api/education.js';
import { t, tf } from '../../i18n/uk.js';
import styles from './Education.module.css';
import { Card, Feedback, useRun } from './parts.js';

const blank = (): EduCustomField => ({
  key: 'x_',
  type: 'text',
  label: { uk: '', en: '' },
  hint: { uk: '', en: '' },
  required: false,
  showOnBoard: false,
  showInTable: true,
  maxLength: 100,
});

/** A minimal editor of the own text fields (P3.1a): the key, the two labels and the length. */
export function FieldsSection({
  fields,
  canEdit,
  onChanged,
  save = saveCustomFields,
  hint = t('education.fields.hint'),
}: {
  fields: EduCustomField[];
  canEdit: boolean;
  onChanged: () => void;
  /** The product the fields belong to (education by default, ADR 0052). */
  save?: (fields: EduCustomField[], confirmWarnings: boolean) => Promise<unknown>;
  hint?: string;
}) {
  const { busy, error, message, run } = useRun();
  const [rows, setRows] = useState<EduCustomField[]>(fields);
  const [confirm, setConfirm] = useState(false);
  const [needConfirm, setNeedConfirm] = useState(false);
  const set = (i: number, patch: Partial<EduCustomField>) =>
    setRows((r) => r.map((f, j) => (j === i ? ({ ...f, ...patch } as EduCustomField) : f)));
  const labelOf = (i: number, lang: 'uk' | 'en', v: string) =>
    set(i, { label: { ...rows[i]!.label, [lang]: v } });
  return (
    <Card title={t('education.fields.title')} hint={hint}>
      {rows.length === 0 ? <p className={styles.hint}>{t('education.fields.empty')}</p> : null}
      {rows.map((f, i) => (
        <div key={i} className={styles.form}>
          <div className={styles.field}>
            <label htmlFor={`edu-fk-${i}`}>{t('education.fields.key')}</label>
            <input
              id={`edu-fk-${i}`}
              value={f.key}
              maxLength={32}
              disabled={!canEdit || fields.some((o) => o.key === f.key)}
              aria-describedby="edu-fields-key-hint"
              onChange={(e) => set(i, { key: e.target.value })}
            />
          </div>
          <div className={styles.field}>
            <label htmlFor={`edu-fu-${i}`}>{t('education.fields.labelUk')}</label>
            <input
              id={`edu-fu-${i}`}
              value={f.label.uk}
              maxLength={80}
              disabled={!canEdit}
              onChange={(e) => labelOf(i, 'uk', e.target.value)}
            />
          </div>
          <div className={styles.field}>
            <label htmlFor={`edu-fe-${i}`}>{t('education.fields.labelEn')}</label>
            <input
              id={`edu-fe-${i}`}
              value={f.label.en}
              maxLength={80}
              disabled={!canEdit}
              onChange={(e) => labelOf(i, 'en', e.target.value)}
            />
          </div>
          <div className={styles.field}>
            <label htmlFor={`edu-fm-${i}`}>{t('education.fields.maxLength')}</label>
            <input
              id={`edu-fm-${i}`}
              type="number"
              min={1}
              max={2000}
              value={f.maxLength ?? 100}
              disabled={!canEdit}
              onChange={(e) => set(i, { maxLength: Number(e.target.value) })}
            />
          </div>
          {canEdit ? (
            <button
              className={styles.danger}
              type="button"
              aria-label={tf('education.fields.remove', { key: f.key })}
              onClick={() => setRows(rows.filter((_, j) => j !== i))}
            >
              ×
            </button>
          ) : null}
        </div>
      ))}
      <p id="edu-fields-key-hint" className={styles.hint}>
        {t('education.fields.keyHint')}
      </p>
      {canEdit ? (
        <div className={styles.row}>
          <button
            className={styles.ghost}
            type="button"
            disabled={rows.length >= 10}
            onClick={() => setRows([...rows, blank()])}
          >
            {t('education.fields.add')}
          </button>
          {needConfirm ? (
            <label>
              <input
                type="checkbox"
                checked={confirm}
                onChange={(e) => setConfirm(e.target.checked)}
              />{' '}
              {t('education.fields.confirm')}
            </label>
          ) : null}
          <button
            className={styles.btn}
            type="button"
            aria-disabled={busy || undefined}
            onClick={async () => {
              const done = await run(() => save(rows, confirm));
              if (done) {
                setNeedConfirm(false);
                setConfirm(false);
                onChanged();
              } else {
                setNeedConfirm(true);
              }
            }}
          >
            {t('education.fields.save')}
          </button>
        </div>
      ) : null}
      <Feedback error={error} message={message} />
      {needConfirm ? <p className={styles.hint}>{t('education.fields.warnings')}</p> : null}
    </Card>
  );
}
