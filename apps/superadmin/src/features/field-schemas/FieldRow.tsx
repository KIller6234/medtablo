// One field of the schema in the editor. Every control is a labelled native input; moving and removing
// are buttons (the keyboard needs nothing else).
import { FIELD_TYPES, type FieldType } from '@medtablo/shared';
import { t } from '../../i18n/uk.js';
import styles from '../clients/clients.module.css';
import { Field } from '../clients/parts.js';
import type { DraftField, DraftProblem } from './draft.js';
import local from './fieldSchemas.module.css';
import { problemText } from './problems.js';

export function FieldRow({
  field,
  index,
  total,
  problems,
  onChange,
  onMove,
  onRemove,
}: {
  field: DraftField;
  index: number;
  total: number;
  problems: readonly DraftProblem[];
  onChange: (patch: Partial<DraftField>) => void;
  onMove: (by: -1 | 1) => void;
  onRemove: () => void;
}) {
  const bad = (...props: string[]) => problems.filter((p) => props.includes(p.prop));
  const err = (...props: string[]) => {
    const first = bad(...props)[0];
    return first ? problemText(first.code) : undefined;
  };
  const name = field.key || String(index + 1);
  const text = (
    label: string,
    prop: keyof DraftField,
    opts: { max: number; hint?: string; error?: string | undefined; mono?: boolean },
  ) => (
    <Field label={label} error={opts.error} {...(opts.hint ? { hint: opts.hint } : {})}>
      {(a) => (
        <input
          {...a}
          maxLength={opts.max}
          value={String(field[prop])}
          spellCheck={false}
          onChange={(e) => onChange({ [prop]: e.target.value } as Partial<DraftField>)}
        />
      )}
    </Field>
  );
  const check = (label: string, prop: 'required' | 'showOnBoard' | 'showInTable') => (
    <label className={styles.check}>
      <input
        type="checkbox"
        checked={field[prop]}
        onChange={(e) => onChange({ [prop]: e.target.checked })}
      />
      {label}
    </label>
  );

  return (
    <fieldset className={local.fieldBox} data-uid={field.uid}>
      <legend>{`${t('fieldSchemas.editor.field')} ${index + 1}: ${name}`}</legend>
      <div className={local.grid}>
        {text(t('fieldSchemas.editor.key'), 'key', {
          max: 32,
          hint: t('fieldSchemas.editor.keyHint'),
          error: err('key'),
        })}
        <Field
          label={t('fieldSchemas.editor.type')}
          {...(field.saved ? { hint: t('fieldSchemas.editor.typeLocked') } : {})}
        >
          {(a) => (
            <select
              {...a}
              value={field.type}
              disabled={field.saved}
              onChange={(e) => onChange({ type: e.target.value as FieldType })}
            >
              {FIELD_TYPES.map((ty) => (
                <option key={ty} value={ty}>
                  {t(`fieldSchemas.types.${ty}`)}
                </option>
              ))}
            </select>
          )}
        </Field>
      </div>
      <div className={local.grid}>
        {text(t('fieldSchemas.editor.labelUk'), 'labelUk', { max: 80, error: err('label') })}
        {text(t('fieldSchemas.editor.labelEn'), 'labelEn', { max: 80, error: err('label') })}
        {text(t('fieldSchemas.editor.hintUk'), 'hintUk', { max: 200, error: err('hint') })}
        {text(t('fieldSchemas.editor.hintEn'), 'hintEn', { max: 200, error: err('hint') })}
      </div>
      {field.type === 'text' ? (
        <div className={local.grid}>
          {text(t('fieldSchemas.editor.minLength'), 'minLength', {
            max: 4,
            error: err('minLength'),
          })}
          {text(t('fieldSchemas.editor.maxLength'), 'maxLength', {
            max: 4,
            error: err('maxLength'),
          })}
        </div>
      ) : null}
      {field.type === 'number' ? (
        <div className={local.grid}>
          {text(t('fieldSchemas.editor.min'), 'min', { max: 16, error: err('min') })}
          {text(t('fieldSchemas.editor.max'), 'max', { max: 16, error: err('max') })}
          {text(t('fieldSchemas.editor.decimals'), 'decimals', { max: 1, error: err('decimals') })}
        </div>
      ) : null}
      {field.type === 'select' ? (
        <Field
          label={t('fieldSchemas.editor.options')}
          hint={t('fieldSchemas.editor.optionsHint')}
          error={err('options')}
        >
          {(a) => (
            <textarea
              {...a}
              rows={4}
              maxLength={6000}
              spellCheck={false}
              value={field.options}
              onChange={(e) => onChange({ options: e.target.value })}
            />
          )}
        </Field>
      ) : null}
      <div className={local.checks}>
        {check(t('fieldSchemas.editor.required'), 'required')}
        {check(t('fieldSchemas.editor.showOnBoard'), 'showOnBoard')}
        {check(t('fieldSchemas.editor.showInTable'), 'showInTable')}
      </div>
      <div className={styles.row}>
        <button
          type="button"
          className={styles.button}
          aria-disabled={index === 0}
          data-action="up"
          onClick={() => onMove(-1)}
        >
          {`${t('fieldSchemas.editor.up')}: ${name}`}
        </button>
        <button
          type="button"
          className={styles.button}
          aria-disabled={index === total - 1}
          data-action="down"
          onClick={() => onMove(1)}
        >
          {`${t('fieldSchemas.editor.down')}: ${name}`}
        </button>
        <button type="button" className={styles.danger} onClick={onRemove}>
          {`${t('fieldSchemas.editor.remove')}: ${name}`}
        </button>
      </div>
    </fieldset>
  );
}
