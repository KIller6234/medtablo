import {
  memo,
  useCallback,
  useId,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import { patchTranslations, type DoctorRow, type TranslationsView } from '../../api/languages.js';
import schedule from '../schedule/Schedule.module.css';
import {
  countFields,
  diffRows,
  normText,
  useRowDrafts,
  type FillResult,
  type RowDrafts,
} from './drafts.js';
import { applySaved, DOCTOR_FIELDS, missing, type DoctorField } from './entity.js';
import { FilterBar } from './FilterBar.js';
import { lt, ltf, type LanguagesKey } from './messages.js';
import { SaveBar } from './SaveBar.js';
import { leaveFieldOnEscape, UnsavedDot } from './StringsEditor.js';
import { useEditorTab } from './useEditorTab.js';
import { fieldProblem, FIELD_MAX } from './validation.js';
import styles from './Editor.module.css';

/** Rows drawn at a time: 2000 doctors stay light. */
export const PAGE_SIZE = 100;

/**
 * Seam for task 4.4 ("Транслітерувати всіх"): the toolbar slot receives this. `fillDrafts` only
 * writes drafts (nothing is saved until the user presses Save), by default leaves fields that
 * already have a text alone, skips fields without a Ukrainian text, does nothing without the right
 * to edit, and reports how many fields it filled and skipped.
 */
export interface DoctorToolbarApi {
  code: string;
  canEdit: boolean;
  rows: readonly DoctorRow[];
  /** Unsaved edits (typed text is never overwritten by a fill). */
  drafts: RowDrafts<DoctorField>;
  fillDrafts: (
    patch: Readonly<Record<string, Partial<Record<DoctorField, string>>>>,
    options?: { overwrite?: boolean },
  ) => FillResult;
}

interface Props {
  code: string;
  canEdit: boolean;
  view: TranslationsView;
  /** Updates the loaded data from its latest value (a reload may have landed meanwhile). */
  setView: (update: (prev: TranslationsView) => TranslationsView) => void;
  reload: () => Promise<boolean>;
  onDirty: (count: number) => void;
  /** Where the "Транслітерувати всіх" button plugs in (in the filter row). */
  toolbarExtras?: (api: DoctorToolbarApi) => ReactNode;
}

const ALL = 'all';
const NONE = 'none';

const FIELD_LABEL: Record<DoctorField, LanguagesKey> = {
  spec: 'doctors.spec',
  name: 'doctors.name',
  note: 'doctors.note',
};

type RowErrors = Partial<Record<DoctorField, string>>;

export function DoctorsEditor({
  code,
  canEdit,
  view,
  setView,
  reload,
  onDirty,
  toolbarExtras,
}: Props) {
  const rows = view.doctors;
  const { drafts, setField, clear, dropSent, fillDrafts } = useRowDrafts<DoctorField>(
    rows,
    canEdit,
  );
  const tab = useEditorTab(reload);
  const { flow, errors, setErrors, clearError, focusKey } = tab;
  const [floor, setFloor] = useState(ALL);
  const [only, setOnly] = useState(false);
  const [query, setQuery] = useState('');
  const [shown, setShown] = useState(PAGE_SIZE);
  const inputs = useRef(new Map<string, HTMLInputElement>());

  const patches = useMemo(() => diffRows(rows, drafts, DOCTOR_FIELDS), [rows, drafts]);
  const changes = countFields(patches);

  useEffect(() => {
    onDirty(changes);
  }, [changes, onDirty]);
  useEffect(() => () => onDirty(0), [onDirty]);
  useEffect(() => {
    if (!focusKey.current) return;
    inputs.current.get(focusKey.current)?.focus();
    focusKey.current = null;
  });

  const floors = useMemo(() => {
    const nums = new Set<number>();
    let loose = false;
    for (const r of rows) {
      if (r.floorNumber === null) loose = true;
      else nums.add(r.floorNumber);
    }
    return { numbers: [...nums].sort((a, b) => a - b), loose };
  }, [rows]);

  const needle = query.trim().toLowerCase();
  const filtered = useMemo(
    () =>
      rows.filter((r) => {
        if (
          floor === NONE ? r.floorNumber !== null : floor !== ALL && String(r.floorNumber) !== floor
        )
          return false;
        // Judged by the saved state, so a row does not vanish while it is typed into.
        if (only && !missing(r.base, r.own, DOCTOR_FIELDS)) return false;
        if (!needle) return true;
        return [r.base.spec, r.base.name, r.base.note, r.own.spec, r.own.name, r.own.note].some(
          (s) => (s ?? '').toLowerCase().includes(needle),
        );
      }),
    [rows, floor, only, needle],
  );
  const visible = filtered.slice(0, shown);
  const untranslated = useMemo(
    () => rows.filter((r) => missing(r.base, r.own, DOCTOR_FIELDS)).length,
    [rows],
  );

  // Per-row error objects: a row re-renders only when its own errors change.
  const rowErrors = useMemo(() => {
    const out = new Map<string, RowErrors>();
    for (const [key, msg] of errors) {
      const [id, f] = key.split(':') as [string, DoctorField];
      out.set(id, { ...out.get(id), [f]: msg });
    }
    return out;
  }, [errors]);

  const registerInput = useCallback((id: string, f: DoctorField, el: HTMLInputElement | null) => {
    const k = `${id}:${f}`;
    if (el) inputs.current.set(k, el);
    else inputs.current.delete(k);
  }, []);
  const change = useCallback(
    (id: string, f: DoctorField, value: string) => {
      setField(id, f, value);
      clearError(`${id}:${f}`);
    },
    [setField, clearError],
  );

  const resetPaging =
    <T,>(set: (v: T) => void) =>
    (v: T) => {
      set(v);
      setShown(PAGE_SIZE);
    };

  function showErrors(found: Map<string, string>, order: string[]) {
    setErrors(found);
    const first = order.find((k) => found.has(k));
    if (first) {
      const id = first.split(':')[0];
      let index = filtered.findIndex((r) => r.id === id);
      if (index < 0) {
        // Hidden by a filter: show everything so the row can be fixed; the index is then in all rows.
        setFloor(ALL);
        setOnly(false);
        setQuery('');
        index = rows.findIndex((r) => r.id === id);
      }
      setShown((s) => Math.max(s, index + 1));
      focusKey.current = first;
    }
    flow.announce(ltf('entity.fixFields', { n: found.size }));
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!canEdit || !tab.canSubmit(patches.length)) return;
    const found = new Map<string, string>();
    const order: string[] = [];
    for (const p of patches) {
      for (const f of DOCTOR_FIELDS) {
        const v = p[f];
        if (v === undefined) continue;
        order.push(`${p.id}:${f}`);
        const problem = fieldProblem('doctor', f, v);
        if (problem) found.set(`${p.id}:${f}`, problem);
      }
    }
    if (found.size > 0) return showErrors(found, order);
    setErrors(new Map());
    const sent = patches;
    const body = { doctors: sent };
    const out = await flow.run(() => patchTranslations(code, body), body);
    if (out.ok) {
      setView((prev) => applySaved(prev, { doctors: sent }));
      dropSent(sent);
      flow.announce(ltf('entity.saved', { n: out.value.doctors }));
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} noValidate className={styles.form}>
      {canEdit ? (
        <p className={schedule.muted}>{lt('doctors.intro')}</p>
      ) : (
        <p className={styles.notice} role="note">
          {lt('doctors.readOnly')}
        </p>
      )}
      <FilterBar
        query={query}
        onQuery={resetPaging(setQuery)}
        only={only}
        onOnly={resetPaging(setOnly)}
        missing={untranslated}
        total={rows.length}
        result={ltf('doctors.count', {
          shown: visible.length,
          filtered: filtered.length,
          total: rows.length,
        })}
        searchPlaceholder={lt('doctors.searchPlaceholder')}
        before={
          <FloorSelect
            value={floor}
            numbers={floors.numbers}
            loose={floors.loose}
            onChange={resetPaging(setFloor)}
          />
        }
        after={
          <div className={styles.toolbarSlot} data-slot="doctors-toolbar">
            {toolbarExtras?.({ code, canEdit, rows, drafts, fillDrafts })}
          </div>
        }
      />
      <p className={styles.count} aria-hidden="true">
        {ltf('doctors.count', {
          shown: visible.length,
          filtered: filtered.length,
          total: rows.length,
        })}
      </p>
      {rows.length === 0 ? <p className={schedule.muted}>{lt('doctors.empty')}</p> : null}
      {rows.length > 0 ? (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <caption className="sr-only">{ltf('doctors.caption', { code })}</caption>
            <colgroup>
              <col className={styles.colFloor} />
              <col className={styles.colName} />
              <col />
            </colgroup>
            <thead>
              <tr>
                <th scope="col">{lt('doctors.colFloor')}</th>
                <th scope="col">{lt('doctors.colName')}</th>
                <th scope="col">{lt('doctors.colFields')}</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((r) => (
                <DoctorTableRow
                  key={r.id}
                  row={r}
                  code={code}
                  canEdit={canEdit}
                  draft={drafts.get(r.id)}
                  errors={rowErrors.get(r.id)}
                  registerInput={registerInput}
                  onChange={change}
                />
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {filtered.length === 0 && rows.length > 0 ? (
        <p className={schedule.muted}>{lt('filter.nothing')}</p>
      ) : null}
      {filtered.length > visible.length ? (
        <button
          type="button"
          className={`${schedule.btn} ${styles.more}`}
          onClick={() => {
            const first = filtered[visible.length];
            if (first && canEdit) {
              const f = DOCTOR_FIELDS.find((x) => (first.base[x] ?? '') !== '');
              if (f) focusKey.current = `${first.id}:${f}`;
            }
            setShown(shown + PAGE_SIZE);
          }}
        >
          {ltf('doctors.more', { n: Math.min(PAGE_SIZE, filtered.length - visible.length) })}
        </button>
      ) : null}
      {canEdit ? (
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
            clear();
            setErrors(new Map());
            flow.setProblem(null);
            flow.announce(lt('save.discarded'));
          }}
        />
      ) : null}
    </form>
  );
}

function FloorSelect({
  value,
  numbers,
  loose,
  onChange,
}: {
  value: string;
  numbers: number[];
  loose: boolean;
  onChange: (v: string) => void;
}) {
  const id = useId();
  return (
    <div className={`${styles.filterField} ${styles.filterNarrow}`}>
      <label htmlFor={id}>{lt('filter.floor')}</label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value={ALL}>{lt('filter.allFloors')}</option>
        {numbers.map((n) => (
          <option key={n} value={String(n)}>
            {ltf('filter.floorN', { n })}
          </option>
        ))}
        {loose ? <option value={NONE}>{lt('filter.noFloor')}</option> : null}
      </select>
    </div>
  );
}

interface RowProps {
  row: DoctorRow;
  code: string;
  canEdit: boolean;
  draft: Readonly<Partial<Record<DoctorField, string>>> | undefined;
  errors: RowErrors | undefined;
  registerInput: (id: string, field: DoctorField, el: HTMLInputElement | null) => void;
  onChange: (id: string, field: DoctorField, value: string) => void;
}

/** One doctor. Memoised: typing in one row re-renders only that row. Ids are unique per row/field. */
const DoctorTableRow = memo(function DoctorTableRow({
  row,
  code,
  canEdit,
  draft,
  errors,
  registerInput,
  onChange,
}: RowProps) {
  const id = `doc-${row.id}`;
  const headId = `${id}-head`;
  return (
    <tr>
      <td>
        <span className={styles.floorLabel}>{lt('doctors.colFloor')} </span>
        {row.floorNumber ?? '—'}
      </td>
      <th scope="row" id={headId} lang="uk" className={styles.nameHead}>
        {row.base.name}
      </th>
      <td>
        {DOCTOR_FIELDS.map((f) => {
          if (!row.base[f]) return null;
          const own = row.own[f] ?? '';
          const value = draft?.[f] ?? own;
          const dirty = draft?.[f] !== undefined && normText(draft[f]!) !== own;
          const error = errors?.[f];
          const inputId = `${id}-${f}-input`;
          const labelId = `${id}-${f}-label`;
          const srcId = `${id}-${f}-src`;
          const errId = `${id}-${f}-err`;
          const countId = `${id}-${f}-count`;
          const max = FIELD_MAX.doctor[f]!;
          const length = normText(value).length;
          const near = length >= Math.floor(max * 0.8);
          const described = [
            f === 'name' ? '' : srcId,
            near && canEdit ? countId : '',
            error ? errId : '',
          ]
            .filter(Boolean)
            .join(' ');
          return (
            <div key={f} className={styles.cell}>
              <label id={labelId} htmlFor={canEdit ? inputId : undefined}>
                {lt(FIELD_LABEL[f])}
              </label>
              {f === 'name' ? null : (
                <span id={srcId} lang="uk" className={styles.srcBox}>
                  {row.base[f]}
                </span>
              )}
              {canEdit ? (
                <span className={styles.inputRow}>
                  <input
                    id={inputId}
                    ref={(el) => registerInput(row.id, f, el)}
                    type="text"
                    value={value}
                    lang={code}
                    dir="auto"
                    maxLength={max}
                    autoComplete="off"
                    spellCheck={false}
                    aria-labelledby={`${labelId} ${headId}`}
                    aria-describedby={described || undefined}
                    aria-invalid={error ? 'true' : undefined}
                    onChange={(e) => onChange(row.id, f, e.target.value)}
                    onKeyDown={leaveFieldOnEscape}
                  />
                  {dirty ? <UnsavedDot /> : null}
                </span>
              ) : value ? (
                <span lang={code} dir="auto" className={styles.readText}>
                  {value}
                </span>
              ) : (
                <span className={styles.none}>{lt('notTranslated')}</span>
              )}
              {near && canEdit ? (
                <span id={countId} className={styles.counter}>
                  {ltf('counter', { n: length, max })}
                </span>
              ) : null}
              {error ? (
                <span id={errId} className={styles.fieldError}>
                  {error}
                </span>
              ) : null}
            </div>
          );
        })}
      </td>
    </tr>
  );
});
