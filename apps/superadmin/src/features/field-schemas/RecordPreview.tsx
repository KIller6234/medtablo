// The preview of the record form (СА-9): inputs drawn from the draft schema; what is typed is checked by
// validateRecord, the same function the server uses. Nothing is saved or sent.
import { useId, useMemo, useRef, useState } from 'react';
import { validateRecord, type FieldDefinition, type FieldSchemaDoc } from '@medtablo/shared';
import { t } from '../../i18n/uk.js';
import styles from '../clients/clients.module.css';
import { focusInvalid } from '../clients/parts.js';
import local from './fieldSchemas.module.css';
import { valueErrorText } from './problems.js';

type Lang = 'uk' | 'en';

export function RecordPreview({ doc, stale }: { doc: FieldSchemaDoc; stale: boolean }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [checked, setChecked] = useState(false);
  const [lang, setLang] = useState<Lang>('uk');
  const base = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const result = useMemo(() => validateRecord(doc, values), [doc, values]);
  const errors = new Map(result.ok ? [] : result.errors.map((e) => [e.key, e.code] as const));
  const shown = (f: FieldDefinition) =>
    errors.has(f.key) && (checked || (values[f.key] ?? '') !== '') ? errors.get(f.key) : undefined;

  const control = (f: FieldDefinition, id: string, describedBy: string | undefined) => {
    const common = {
      id,
      value: values[f.key] ?? '',
      'aria-required': f.required || undefined,
      'aria-invalid': shown(f) ? (true as const) : undefined,
      'aria-describedby': describedBy,
    };
    const set = (v: string) => setValues((s) => ({ ...s, [f.key]: v }));
    if (f.type === 'select') {
      return (
        <select {...common} onChange={(e) => set(e.target.value)}>
          <option value="">{t('fieldSchemas.preview.pick')}</option>
          {(f.options ?? []).map((o) => (
            <option key={o.value} value={o.value} lang={lang}>
              {o.label[lang]}
            </option>
          ))}
        </select>
      );
    }
    const type =
      f.type === 'time'
        ? 'time'
        : f.type === 'date'
          ? 'date'
          : f.type === 'link' || f.type === 'image'
            ? 'url'
            : 'text';
    return (
      <input
        {...common}
        type={type}
        {...(f.type === 'number' ? { inputMode: 'decimal' as const } : {})}
        onChange={(e) => set(e.target.value)}
      />
    );
  };

  return (
    <section
      className={`${styles.panel} ${local.preview} ${local.controls}`}
      aria-labelledby={`${base}-h`}
    >
      <h3 id={`${base}-h`}>{t('fieldSchemas.preview.title')}</h3>
      <p className={styles.hint}>{t('fieldSchemas.preview.hint')}</p>
      {stale ? (
        <p role="status" className={styles.error}>
          {t('fieldSchemas.preview.fixFirst')}
        </p>
      ) : null}
      <div className={styles.field}>
        <label htmlFor={`${base}-lang`}>{t('fieldSchemas.preview.lang')}</label>
        <select id={`${base}-lang`} value={lang} onChange={(e) => setLang(e.target.value as Lang)}>
          {(['uk', 'en'] as const).map((l) => (
            <option key={l} value={l}>
              {l}
            </option>
          ))}
        </select>
      </div>
      {doc.fields.length === 0 ? <p>{t('fieldSchemas.preview.empty')}</p> : null}
      <form
        ref={formRef}
        className={styles.stack}
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          setChecked(true);
          focusInvalid(formRef.current);
        }}
      >
        {doc.fields.map((f) => {
          const id = `${base}-${f.key}`;
          const code = shown(f);
          const described = [f.hint[lang] ? `${id}-hint` : '', code ? `${id}-err` : '']
            .join(' ')
            .trim();
          return (
            <div key={f.key} className={styles.field}>
              <label htmlFor={id} lang={lang}>
                {f.label[lang]}
                {f.required ? (
                  <span className={local.star} aria-hidden="true">
                    {' '}
                    *
                  </span>
                ) : null}
              </label>
              {control(f, id, described || undefined)}
              {f.hint[lang] ? (
                <span id={`${id}-hint`} className={styles.hint} lang={lang}>
                  {f.hint[lang]}
                </span>
              ) : null}
              {code ? (
                <span id={`${id}-err`} className={styles.error}>
                  {valueErrorText(code as Parameters<typeof valueErrorText>[0])}
                </span>
              ) : null}
            </div>
          );
        })}
        {doc.fields.length > 0 ? (
          <button type="submit" className={styles.button}>
            {t('fieldSchemas.preview.check')}
          </button>
        ) : null}
      </form>
      <p role="status">
        {checked
          ? result.ok
            ? t('fieldSchemas.preview.valid')
            : t('fieldSchemas.preview.invalid')
          : ''}
      </p>
    </section>
  );
}
