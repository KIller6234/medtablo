// The editor of one schema (СА-9): fields, preview, history, Excel template, saving with a reason.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { FieldSchemaDoc, SchemaChangeIssue } from '@medtablo/shared';
import { ApiError } from '../../api/errors.js';
import {
  excelTemplate,
  getSchema,
  updateSchema,
  type SchemaDetail,
} from '../../api/fieldSchemas.js';
import { t } from '../../i18n/uk.js';
import styles from '../clients/clients.module.css';
import { errorText, useLoad, usePageTitle } from '../clients/hooks.js';
import { ActionDialog, Field, focusInvalid, LoadState } from '../clients/parts.js';
import { fromDoc, move, newField, parseDraft, toDocInput, type DraftField } from './draft.js';
import { buildTemplateBlob, downloadBlob } from './excelFile.js';
import { FieldRow } from './FieldRow.js';
import local from './fieldSchemas.module.css';
import { History } from './History.js';
import { RecordPreview } from './RecordPreview.js';
import { FIELD_LIMITS } from '@medtablo/shared';

export function SchemaEditor({ id, onBack }: { id: string; onBack: () => void }) {
  const [message, setMessage] = useState('');
  const load = useLoad(`schema-${id}`, (signal) => getSchema(id, signal));
  return (
    <>
      {/* One live region for the whole editor: it stays in the page while the schema reloads. */}
      <p role="status" className={styles.visuallyHidden}>
        {message}
      </p>
      {load.data ? (
        <Body
          key={`${load.data.id}:${load.data.version}`}
          detail={load.data}
          say={setMessage}
          onBack={onBack}
          onSaved={(v) => {
            setMessage(`${t('fieldSchemas.editor.saved')} ${v}`);
            load.reload();
          }}
        />
      ) : (
        <LoadState error={load.error} retry={load.reload} />
      )}
    </>
  );
}

function Body({
  detail,
  say,
  onBack,
  onSaved,
}: {
  detail: SchemaDetail;
  say: (text: string) => void;
  onBack: () => void;
  onSaved: (version: number) => void;
}) {
  usePageTitle(`${t('fieldSchemas.editor.heading')} ${detail.name}`);
  const [name, setName] = useState(detail.name);
  const [fields, setFields] = useState<DraftField[]>(() => fromDoc(detail.doc));
  const initial = useRef(JSON.stringify(toDocInput(fromDoc(detail.doc))));
  const [showProblems, setShowProblems] = useState(false);
  const [saving, setSaving] = useState(false);
  const [nameBad, setNameBad] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const setAnnounce = say;
  const [excelMessage, setExcelMessage] = useState('');
  const form = useRef<HTMLDivElement>(null);
  useEffect(() => heading.current?.focus(), []);
  const focusAfter = useRef<{ uid: number; action: string } | null>(null);
  const lastGood = useRef<FieldSchemaDoc>(detail.doc);

  const parsed = useMemo(() => parseDraft(fields), [fields]);
  if (parsed.ok) lastGood.current = parsed.doc;
  const dirty = name !== detail.name || JSON.stringify(toDocInput(fields)) !== initial.current;
  const savedKeys = useMemo(() => new Set(detail.doc.fields.map((f) => f.key)), [detail.doc]);

  useEffect(() => {
    const f = focusAfter.current;
    if (!f) return;
    focusAfter.current = null;
    form.current?.querySelector<HTMLElement>(`[data-uid="${f.uid}"] ${f.action}`)?.focus();
  });

  const problemsFor = (i: number) =>
    showProblems && !parsed.ok ? parsed.problems.filter((p) => p.index === i) : [];

  const update = (uid: number, patch: Partial<DraftField>) =>
    setFields((list) => list.map((f) => (f.uid === uid ? { ...f, ...patch } : f)));

  const add = () => {
    if (fields.length >= FIELD_LIMITS.fields) {
      setAnnounce(t('fieldSchemas.editor.limitReached'));
      return;
    }
    const f = newField(fields);
    focusAfter.current = { uid: f.uid, action: 'input' };
    setFields([...fields, f]);
    setAnnounce(`${t('fieldSchemas.editor.added')}: ${f.key}`);
  };

  const shift = (index: number, by: -1 | 1) => {
    const f = fields[index]!;
    const to = index + by;
    if (to < 0 || to >= fields.length) {
      setAnnounce(t(to < 0 ? 'fieldSchemas.editor.firstField' : 'fieldSchemas.editor.lastField'));
      return;
    }
    focusAfter.current = { uid: f.uid, action: `[data-action="${by < 0 ? 'up' : 'down'}"]` };
    setFields(move(fields, index, by));
    setAnnounce(`${t('fieldSchemas.editor.moved')}: ${f.key}, ${to + 1} / ${fields.length}`);
  };

  const remove = (index: number) => {
    const f = fields[index]!;
    setFields(fields.filter((_x, i) => i !== index));
    setAnnounce(`${t('fieldSchemas.editor.removed')}: ${f.key}`);
    focusAfter.current = null;
    requestAnimationFrame(() => form.current?.querySelector<HTMLElement>('[data-add]')?.focus());
  };

  const useAsBase = (doc: FieldSchemaDoc) => {
    setFields(fromDoc(doc).map((f) => ({ ...f, saved: savedKeys.has(f.key) })));
    setAnnounce(t('fieldSchemas.history.based'));
  };

  const download = async (lang: 'uk' | 'en') => {
    setExcelMessage('');
    try {
      const tpl = await excelTemplate(detail.id, lang);
      downloadBlob(await buildTemplateBlob(tpl.data, tpl.hints), tpl.fileName);
      setExcelMessage(t('fieldSchemas.excel.done'));
    } catch (e) {
      setExcelMessage(e instanceof ApiError ? e.message : t('fieldSchemas.excel.failed'));
    }
  };

  return (
    <section className={`${styles.stack} ${local.controls}`} ref={form}>
      <div className={styles.head}>
        <button type="button" className={styles.button} onClick={onBack}>
          {t('fieldSchemas.editor.back')}
        </button>
        <p>{`${detail.productCode} / ${detail.code}, ${t('fieldSchemas.editor.version')} ${detail.version}`}</p>
      </div>
      <h2 ref={heading} tabIndex={-1} className={local.heading}>
        {`${t('fieldSchemas.editor.heading')} ${detail.name}`}
      </h2>
      <div className={local.layout}>
        <div className={styles.stack}>
          <div className={styles.panel}>
            <Field
              label={t('fieldSchemas.editor.name')}
              error={nameBad ? t('fieldSchemas.editor.nameRequired') : undefined}
            >
              {(a) => (
                <input
                  {...a}
                  value={name}
                  maxLength={120}
                  onChange={(e) => {
                    setName(e.target.value);
                    if (e.target.value.trim()) setNameBad(false);
                  }}
                />
              )}
            </Field>
            <h3>{t('fieldSchemas.editor.fields')}</h3>
            {fields.length === 0 ? <p>{t('fieldSchemas.editor.noFields')}</p> : null}
            {fields.map((f, i) => (
              <FieldRow
                key={f.uid}
                field={{ ...f, saved: f.saved && savedKeys.has(f.key) }}
                index={i}
                total={fields.length}
                problems={problemsFor(i)}
                onChange={(patch) => update(f.uid, patch)}
                onMove={(by) => shift(i, by)}
                onRemove={() => remove(i)}
              />
            ))}
            <div className={styles.row}>
              <button
                type="button"
                className={styles.button}
                data-add
                aria-disabled={fields.length >= FIELD_LIMITS.fields}
                onClick={add}
              >
                {t('fieldSchemas.editor.add')}
              </button>
              <span
                className={styles.hint}
              >{`${t('fieldSchemas.editor.limit')} ${FIELD_LIMITS.fields}`}</span>
            </div>
            {showProblems && !parsed.ok ? (
              <p role="alert" className={styles.error}>
                {`${t('fieldSchemas.editor.problems')}. ${t('fieldSchemas.editor.errorCount')}: ${parsed.problems.length}`}
              </p>
            ) : null}
            <div className={styles.row}>
              <button
                type="button"
                className={styles.primary}
                onClick={() => {
                  const noName = !name.trim();
                  setNameBad(noName);
                  if (!parsed.ok) setShowProblems(true);
                  if (noName || !parsed.ok) {
                    focusInvalid(form.current);
                    return;
                  }
                  setSaving(true);
                }}
              >
                {t('fieldSchemas.editor.save')}
              </button>
              {dirty ? (
                <span className={styles.hint}>{t('fieldSchemas.editor.unsaved')}</span>
              ) : null}
            </div>
          </div>
          <section className={styles.panel} aria-labelledby="excel-h">
            <h3 id="excel-h">{t('fieldSchemas.excel.title')}</h3>
            <p className={styles.hint}>{t('fieldSchemas.excel.hint')}</p>
            <div className={styles.row}>
              <button type="button" className={styles.button} onClick={() => void download('uk')}>
                {t('fieldSchemas.excel.uk')}
              </button>
              <button type="button" className={styles.button} onClick={() => void download('en')}>
                {t('fieldSchemas.excel.en')}
              </button>
            </div>
            <p role="status">{excelMessage}</p>
          </section>
          <History detail={detail} onUseAsBase={useAsBase} />
        </div>
        <RecordPreview doc={lastGood.current} stale={!parsed.ok} />
      </div>
      {saving && parsed.ok ? (
        <SaveDialog
          detail={detail}
          name={name.trim()}
          doc={parsed.doc}
          onClose={() => setSaving(false)}
          onSaved={onSaved}
        />
      ) : null}
    </section>
  );
}

function SaveDialog({
  detail,
  name,
  doc,
  onClose,
  onSaved,
}: {
  detail: SchemaDetail;
  name: string;
  doc: FieldSchemaDoc;
  onClose: () => void;
  onSaved: (version: number) => void;
}) {
  const [warnings, setWarnings] = useState<SchemaChangeIssue[]>([]);
  const [confirm, setConfirm] = useState(false);
  const [noConfirm, setNoConfirm] = useState(false);
  return (
    <ActionDialog
      title={t('fieldSchemas.save.title')}
      submitLabel={t('fieldSchemas.save.submit')}
      onClose={onClose}
      onSubmit={(reason) => {
        if (!name) return false;
        if (warnings.length > 0 && !confirm) {
          setNoConfirm(true);
          return false;
        }
        return updateSchema(detail.id, {
          name,
          doc,
          expectedVersion: detail.version,
          confirmWarnings: confirm,
          reason,
        })
          .then((saved) => onSaved(saved.version))
          .catch((e: unknown) => {
            if (e instanceof ApiError && e.code === 'schema_warnings' && Array.isArray(e.details)) {
              setWarnings(e.details as SchemaChangeIssue[]);
            }
            throw e instanceof ApiError ? e : new Error(errorText(e));
          });
      }}
    >
      {warnings.length > 0 ? (
        <fieldset className={local.warnings}>
          <legend>{t('fieldSchemas.save.warnings')}</legend>
          <div role="alert">
            <ul className={local.list}>
              {warnings.map((w) => (
                <li
                  key={`${w.key}-${w.code}`}
                >{`${w.key}: ${t(`fieldSchemas.save.change.${w.code}`)}`}</li>
              ))}
            </ul>
          </div>
          <label className={styles.check}>
            <input
              type="checkbox"
              checked={confirm}
              aria-invalid={noConfirm && !confirm ? true : undefined}
              onChange={(e) => setConfirm(e.target.checked)}
            />
            {t('fieldSchemas.save.confirm')}
          </label>
          {noConfirm && !confirm ? (
            <p role="alert" className={styles.error}>
              {t('fieldSchemas.save.mustConfirm')}
            </p>
          ) : null}
        </fieldset>
      ) : null}
    </ActionDialog>
  );
}
