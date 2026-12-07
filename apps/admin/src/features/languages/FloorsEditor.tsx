import { useEffect, useId, useMemo, useRef, type FormEvent } from 'react';
import { patchTranslations, type FloorRow, type TranslationsView } from '../../api/languages.js';
import schedule from '../schedule/Schedule.module.css';
import { countFields, diffRows, normText, useRowDrafts } from './drafts.js';
import { applySaved, FLOOR_FIELDS, ORG_FIELDS, type FloorField, type OrgField } from './entity.js';
import { lt, ltf, type LanguagesKey } from './messages.js';
import { SaveBar } from './SaveBar.js';
import { leaveFieldOnEscape, UnsavedDot } from './StringsEditor.js';
import { useEditorTab } from './useEditorTab.js';
import { fieldProblem, FIELD_MAX, type EntityKind } from './validation.js';
import styles from './Editor.module.css';

interface Props {
  code: string;
  /** Floors and shelters: admin and editor. */
  canEdit: boolean;
  /** The organization name is a setting: admin only. */
  canEditOrg: boolean;
  view: TranslationsView;
  /** Updates the loaded data from its latest value (a reload may have landed meanwhile). */
  setView: (update: (prev: TranslationsView) => TranslationsView) => void;
  reload: () => Promise<boolean>;
  onDirty: (count: number) => void;
}

const ORG_ID = 'organization';

const FLOOR_LABEL: Record<FloorField, LanguagesKey> = {
  name: 'floors.name',
  shelter: 'floors.shelter',
};
const ORG_LABEL: Record<OrgField, LanguagesKey> = {
  name: 'floors.orgName',
  subtitle: 'floors.orgSubtitle',
};

type Bind = (key: string) => (el: HTMLInputElement | HTMLTextAreaElement | null) => void;

/** Floor names, shelter texts and the organization name/subtitle in one language. */
export function FloorsEditor({ code, canEdit, canEditOrg, view, setView, reload, onDirty }: Props) {
  const floorRows = view.floors;
  const orgRow = useMemo(
    () => [{ id: ORG_ID, own: view.organization.own, base: view.organization.base }],
    [view.organization],
  );
  const floorDrafts = useRowDrafts<FloorField>(floorRows, canEdit);
  const orgDrafts = useRowDrafts<OrgField>(orgRow, canEditOrg);
  const tab = useEditorTab(reload);
  const { flow, errors, setErrors, clearError, focusKey } = tab;
  const fields = useRef(new Map<string, HTMLInputElement | HTMLTextAreaElement>());
  const orgHeadingId = useId();

  const floorPatches = useMemo(
    () => (canEdit ? diffRows(floorRows, floorDrafts.drafts, FLOOR_FIELDS) : []),
    [floorRows, floorDrafts.drafts, canEdit],
  );
  const orgPatches = useMemo(
    () => (canEditOrg ? diffRows(orgRow, orgDrafts.drafts, ORG_FIELDS) : []),
    [orgRow, orgDrafts.drafts, canEditOrg],
  );
  const changes = countFields(floorPatches) + countFields(orgPatches);

  useEffect(() => {
    onDirty(changes);
  }, [changes, onDirty]);
  useEffect(() => () => onDirty(0), [onDirty]);
  useEffect(() => {
    if (!focusKey.current) return;
    fields.current.get(focusKey.current)?.focus();
    focusKey.current = null;
  });

  const bind: Bind = (key) => (el) => {
    if (el) fields.current.set(key, el);
    else fields.current.delete(key);
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!tab.canSubmit(changes)) return;
    const found = new Map<string, string>();
    const order: string[] = [];
    const check = (kind: EntityKind, key: string, field: string, value: string | undefined) => {
      if (value === undefined) return;
      order.push(key);
      const problem = fieldProblem(kind, field, value);
      if (problem) found.set(key, problem);
    };
    for (const p of orgPatches)
      for (const f of ORG_FIELDS) check('organization', `${ORG_ID}:${f}`, f, p[f]);
    for (const p of floorPatches)
      for (const f of FLOOR_FIELDS) check('floor', `${p.id}:${f}`, f, p[f]);
    if (found.size > 0) {
      setErrors(found);
      focusKey.current = order.find((k) => found.has(k)) ?? null;
      flow.announce(ltf('entity.fixFields', { n: found.size }));
      return;
    }
    setErrors(new Map());
    const org = orgPatches[0];
    const organization = org
      ? {
          ...(org.name !== undefined ? { name: org.name } : {}),
          ...(org.subtitle !== undefined ? { subtitle: org.subtitle } : {}),
        }
      : undefined;
    const sentFloors = floorPatches;
    const body = {
      ...(sentFloors.length > 0 ? { floors: sentFloors } : {}),
      ...(organization ? { organization } : {}),
    };
    const out = await flow.run(() => patchTranslations(code, body), body);
    if (out.ok) {
      setView((prev) =>
        applySaved(prev, { floors: sentFloors, ...(org ? { organization: org } : {}) }),
      );
      floorDrafts.dropSent(sentFloors);
      if (org) orgDrafts.dropSent([org]);
      flow.announce(ltf('entity.savedFloors', { n: out.value.floors + out.value.organization }));
    }
  }

  const editable = canEdit || canEditOrg;
  const orgDraft = orgDrafts.drafts.get(ORG_ID);

  return (
    <form onSubmit={(e) => void submit(e)} noValidate className={styles.form}>
      {!canEdit ? (
        <p className={styles.notice} role="note">
          {lt('floors.readOnly')}
        </p>
      ) : (
        <p className={schedule.muted}>{lt('floors.intro')}</p>
      )}
      <section className={styles.orgBlock} aria-labelledby={orgHeadingId}>
        <h3 id={orgHeadingId} className={styles.subHeading}>
          {lt('floors.orgTitle')}
        </h3>
        {!canEditOrg ? <p className={schedule.muted}>{lt('floors.orgReadOnly')}</p> : null}
        <div className={styles.orgGrid}>
          {ORG_FIELDS.map((f) =>
            view.organization.base[f] ? (
              <TextField
                key={f}
                idBase={`org-${f}`}
                code={code}
                canEdit={canEditOrg}
                source={view.organization.base[f]}
                own={view.organization.own[f] ?? ''}
                value={orgDraft?.[f] ?? view.organization.own[f] ?? ''}
                max={FIELD_MAX.organization[f]!}
                label={lt(ORG_LABEL[f])}
                error={errors.get(`${ORG_ID}:${f}`)}
                bind={bind(`${ORG_ID}:${f}`)}
                onChange={(v) => {
                  orgDrafts.setField(ORG_ID, f, v);
                  clearError(`${ORG_ID}:${f}`);
                }}
              />
            ) : null,
          )}
        </div>
      </section>
      {floorRows.length === 0 ? <p className={schedule.muted}>{lt('floors.empty')}</p> : null}
      {floorRows.length > 0 ? (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <caption className="sr-only">{ltf('floors.caption', { code })}</caption>
            <colgroup>
              <col className={styles.colName} />
              <col />
            </colgroup>
            <thead>
              <tr>
                <th scope="col">{lt('doctors.colFloor')}</th>
                <th scope="col">{lt('doctors.colFields')}</th>
              </tr>
            </thead>
            <tbody>
              {floorRows.map((r) => (
                <FloorTableRow
                  key={r.id}
                  row={r}
                  code={code}
                  canEdit={canEdit}
                  draft={floorDrafts.drafts.get(r.id)}
                  errors={errors}
                  bind={bind}
                  onChange={(f, v) => {
                    floorDrafts.setField(r.id, f, v);
                    clearError(`${r.id}:${f}`);
                  }}
                />
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {editable ? (
        <SaveBar
          changes={changes}
          invalid={errors.size}
          busy={flow.busy}
          waiting={flow.waiting}
          status={flow.message}
          problem={flow.problem}
          reloading={tab.reloading}
          saveRef={tab.saveRef}
          onReload={() => void tab.reloadKeepingDrafts()}
          onDiscard={() => {
            floorDrafts.clear();
            orgDrafts.clear();
            setErrors(new Map());
            flow.setProblem(null);
            flow.announce(lt('save.discarded'));
          }}
        />
      ) : null}
    </form>
  );
}

interface FieldProps {
  idBase: string;
  code: string;
  canEdit: boolean;
  source: string;
  own: string;
  value: string;
  max: number;
  multiline?: boolean;
  label: string;
  /** Id of the row header (floor) that completes the label. */
  labelledBy?: string;
  error: string | undefined;
  bind: (el: HTMLInputElement | HTMLTextAreaElement | null) => void;
  onChange: (value: string) => void;
}

function TextField(p: FieldProps) {
  const id = `${p.idBase}-input`;
  const labelId = `${p.idBase}-label`;
  const srcId = `${p.idBase}-src`;
  const errId = `${p.idBase}-err`;
  const countId = `${p.idBase}-count`;
  const length = normText(p.value).length;
  const near = length >= Math.floor(p.max * 0.8);
  const dirty = normText(p.value) !== p.own;
  const described = [srcId, near && p.canEdit ? countId : '', p.error ? errId : '']
    .filter(Boolean)
    .join(' ');
  const common = {
    id,
    ref: p.bind,
    value: p.value,
    lang: p.code,
    dir: 'auto' as const,
    maxLength: p.max,
    autoComplete: 'off',
    spellCheck: false,
    'aria-labelledby': p.labelledBy ? `${labelId} ${p.labelledBy}` : labelId,
    'aria-describedby': described,
    'aria-invalid': p.error ? ('true' as const) : undefined,
    onKeyDown: leaveFieldOnEscape,
  };
  return (
    <div className={styles.cell}>
      <label id={labelId} htmlFor={p.canEdit ? id : undefined}>
        {p.label}
      </label>
      <span id={srcId} lang="uk" className={styles.srcBox}>
        {p.source}
      </span>
      {p.canEdit ? (
        <span className={styles.inputRow}>
          {p.multiline ? (
            <textarea {...common} rows={3} onChange={(e) => p.onChange(e.target.value)} />
          ) : (
            <input {...common} type="text" onChange={(e) => p.onChange(e.target.value)} />
          )}
          {dirty ? <UnsavedDot /> : null}
        </span>
      ) : p.value ? (
        <span lang={p.code} dir="auto" className={styles.readText}>
          {p.value}
        </span>
      ) : (
        <span className={styles.none}>{lt('notTranslated')}</span>
      )}
      {near && p.canEdit ? (
        <span id={countId} className={styles.counter}>
          {ltf('counter', { n: length, max: p.max })}
        </span>
      ) : null}
      {p.error ? (
        <span id={errId} className={styles.fieldError}>
          {p.error}
        </span>
      ) : null}
    </div>
  );
}

function FloorTableRow({
  row,
  code,
  canEdit,
  draft,
  errors,
  bind,
  onChange,
}: {
  row: FloorRow;
  code: string;
  canEdit: boolean;
  draft: Readonly<Partial<Record<FloorField, string>>> | undefined;
  errors: ReadonlyMap<string, string>;
  bind: Bind;
  onChange: (field: FloorField, value: string) => void;
}) {
  const headId = `floor-${row.id}-head`;
  return (
    <tr>
      <th scope="row" id={headId} className={styles.nameHead}>
        {ltf('filter.floorN', { n: row.number })}
      </th>
      <td>
        {FLOOR_FIELDS.map((f) =>
          row.base[f] ? (
            <TextField
              key={f}
              idBase={`floor-${row.id}-${f}`}
              code={code}
              canEdit={canEdit}
              source={row.base[f]}
              own={row.own[f] ?? ''}
              value={draft?.[f] ?? row.own[f] ?? ''}
              max={FIELD_MAX.floor[f]!}
              multiline={f === 'shelter'}
              label={lt(FLOOR_LABEL[f])}
              labelledBy={headId}
              error={errors.get(`${row.id}:${f}`)}
              bind={bind(`${row.id}:${f}`)}
              onChange={(v) => onChange(f, v)}
            />
          ) : null,
        )}
      </td>
    </tr>
  );
}
