import {
  BUILTIN_STRINGS,
  STRING_GROUPS,
  STRING_GROUP_NAMES,
  STRING_KEYS,
  STRING_PLACEHOLDERS,
  maxLengthOfString,
  type StringKey,
  type Strings,
} from '@medtablo/shared';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { getStrings, patchStrings } from '../../api/languages.js';
import { ConfirmDialog } from '../../ui/ConfirmDialog.js';
import { useAsync } from '../../app/hooks/useAsync.js';
import schedule from '../schedule/Schedule.module.css';
import { diffStrings, dropSentStrings, normText } from './drafts.js';
import { FilterBar } from './FilterBar.js';
import { lt, ltf } from './messages.js';
import { SaveBar } from './SaveBar.js';
import { stringProblem, stringReasonText } from './validation.js';
import { useEditorTab } from './useEditorTab.js';
import styles from './Editor.module.css';

interface Props {
  code: string;
  canEdit: boolean;
  /** Number of unsaved changes (0 = clean); the editor uses it for the leave guard. */
  onDirty: (count: number) => void;
}

const builtinDefaults = (code: string): Strings | undefined =>
  Object.hasOwn(BUILTIN_STRINGS, code)
    ? (BUILTIN_STRINGS as Record<string, Strings>)[code]
    : undefined;

const hintOf = (key: StringKey): string | null => {
  if (key === 'locale') return lt('strings.localeHint');
  if (key.startsWith('day')) return lt('strings.dayHint');
  const ph = STRING_PLACEHOLDERS[key];
  return ph?.length
    ? ltf('strings.placeholderHint', { list: ph.map((p) => `{${p}}`).join(' ') })
    : null;
};

/** Interface strings of the board: one row per key, the Ukrainian text is the row's name. */
export function StringsEditor({ code, canEdit, onDirty }: Props) {
  const res = useAsync((signal) => getStrings(code, signal), [code]);
  const tab = useEditorTab(res.reload);
  const { flow, errors, setErrors, clearError, focusKey } = tab;
  const [drafts, setDrafts] = useState<ReadonlyMap<string, string>>(new Map());
  const [only, setOnly] = useState(false);
  const [onlyChanged, setOnlyChanged] = useState(false);
  const [confirmAll, setConfirmAll] = useState(false);
  const revertAllRef = useRef<HTMLButtonElement>(null);
  const [query, setQuery] = useState('');
  const inputs = useRef(new Map<string, HTMLInputElement>());
  const defaults = useMemo(() => builtinDefaults(code), [code]);
  const view = res.data;

  const current = (key: string): string => view?.own[key] ?? defaults?.[key as StringKey] ?? '';
  const fallback = (key: string): string => defaults?.[key as StringKey] ?? '';
  const diff = view ? diffStrings(drafts, current, fallback) : {};
  const changes = Object.keys(diff).length;

  useEffect(() => {
    onDirty(changes);
  }, [changes, onDirty]);
  useEffect(() => () => onDirty(0), [onDirty]);

  useEffect(() => {
    if (!focusKey.current) return;
    inputs.current.get(focusKey.current)?.focus();
    focusKey.current = null;
  });

  if (res.error && !view) {
    return (
      <div role="alert" className={schedule.alert}>
        <p>
          {lt('strings.loadError')}: {res.error}
        </p>
        <button type="button" className={schedule.btn} onClick={() => void res.reload()}>
          {lt('rotation.retry')}
        </button>
      </div>
    );
  }
  if (!view) {
    return (
      <p role="status" className={schedule.muted}>
        {lt('strings.loading')}
      </p>
    );
  }

  // Saved state only (like the other filters): the row does not vanish while it is typed into.
  function changedFromFile(key: string): boolean {
    return defaults !== undefined && current(key) !== fallback(key);
  }
  // What the language would hold now (saved + drafts) and differs from its files (or, with no file, is filled).
  const differing = STRING_KEYS.filter((k) => {
    const typed = normText(drafts.get(k) ?? current(k));
    return (typed === '' ? fallback(k) : typed) !== fallback(k);
  });
  const differingSet = new Set<string>(differing);
  const needle = query.trim().toLowerCase();
  const matches = (key: StringKey): boolean => {
    // The server state decides (not the draft), so a row never vanishes while it is typed into.
    if (only && current(key) !== '') return false;
    if (onlyChanged && !changedFromFile(key)) return false;
    if (!needle) return true;
    return [key, view.base[key] ?? '', current(key)].some((s) => s.toLowerCase().includes(needle));
  };
  const shownKeys = STRING_KEYS.filter(matches);
  const untranslated = STRING_KEYS.filter((k) => current(k) === '').length;

  function setDraft(key: string, value: string) {
    setDrafts((prev) => new Map(prev).set(key, value));
    clearError(key);
  }

  function revertKeys(keys: readonly string[]) {
    setDrafts((prev) => {
      const next = new Map(prev);
      for (const k of keys) next.set(k, '');
      return next;
    });
    for (const k of keys) clearError(k);
  }

  function revertRow(key: StringKey) {
    revertKeys([key]);
    focusKey.current = key;
    flow.announce(ltf(defaults ? 'strings.rowReverted' : 'strings.rowCleared', { name: key }));
  }

  function revertAll() {
    const n = differing.length;
    revertKeys(differing);
    setConfirmAll(false);
    flow.announce(ltf(defaults ? 'strings.allReverted' : 'strings.allCleared', { n }));
  }

  function showErrors(found: Map<string, string>) {
    setErrors(found);
    // Rows hidden by a filter must be visible to be fixed.
    setOnly(false);
    setQuery('');
    const first = STRING_KEYS.find((k) => found.has(k));
    if (first) focusKey.current = first;
    flow.announce(ltf('strings.fixRows', { n: found.size }));
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!canEdit || !tab.canSubmit(changes)) return;
    const found = new Map<string, string>();
    for (const [key, value] of Object.entries(diff)) {
      const problem = stringProblem(key as StringKey, value);
      if (problem) found.set(key, problem);
    }
    if (found.size > 0) return showErrors(found);
    setErrors(new Map());
    const sent = { ...diff };
    const body = { strings: sent };
    const out = await flow.run(() => patchStrings(code, body), body);
    if (out.ok) {
      res.setData((prev) => (prev ? { ...prev, own: out.value.own } : prev));
      // Only what was sent: keystrokes made while the request was in flight stay drafts.
      setDrafts((prev) => dropSentStrings(prev, sent));
      flow.announce(ltf('strings.saved', { n: out.value.changed }));
    } else if (out.problem.kind === 'invalidStrings') {
      const mapped = new Map<string, string>();
      for (const r of out.problem.rows ?? []) {
        mapped.set(r.key, stringReasonText(r.reason, r.key as StringKey));
      }
      if (mapped.size > 0) showErrors(mapped);
    }
  }

  const groups = STRING_GROUP_NAMES.map((g) => ({
    name: g,
    keys: STRING_GROUPS[g].filter((k) => shownKeys.includes(k)),
  })).filter((g) => g.keys.length > 0);

  return (
    <form onSubmit={(e) => void submit(e)} noValidate className={styles.form}>
      {!canEdit ? (
        <p className={styles.notice} role="note">
          {lt('strings.readOnly')}
        </p>
      ) : (
        <p className={schedule.muted}>
          {lt('strings.intro')} {defaults ? lt('strings.builtinBlank') : ''}
        </p>
      )}
      <FilterBar
        query={query}
        onQuery={setQuery}
        only={only}
        onOnly={setOnly}
        missing={untranslated}
        total={STRING_KEYS.length}
        result={ltf('strings.count', { shown: shownKeys.length, total: STRING_KEYS.length })}
        searchPlaceholder={lt('strings.searchPlaceholder')}
        after={
          <>
            {defaults ? (
              <label className={styles.checkLabel}>
                <input
                  type="checkbox"
                  checked={onlyChanged}
                  onChange={(e) => setOnlyChanged(e.target.checked)}
                />
                {lt('strings.onlyChanged')}
              </label>
            ) : null}
            {canEdit ? (
              <button
                type="button"
                ref={revertAllRef}
                className={schedule.btn}
                aria-disabled={differing.length === 0}
                onClick={() => {
                  if (differing.length > 0) setConfirmAll(true);
                }}
              >
                {lt(defaults ? 'strings.revertAll' : 'strings.clearAll')}
              </button>
            ) : null}
          </>
        }
      />
      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <caption className="sr-only">{ltf('strings.caption', { code })}</caption>
          <colgroup>
            <col className={styles.colSrcWide} />
            <col />
          </colgroup>
          <thead>
            <tr>
              <th scope="col">{lt('strings.colSource')}</th>
              <th scope="col">{lt('strings.colTranslation')}</th>
            </tr>
          </thead>
          {groups.map((g) => (
            <tbody key={g.name}>
              <tr className={styles.groupRow}>
                <th scope="rowgroup" colSpan={2}>
                  {lt(`strings.group.${g.name}`)}
                </th>
              </tr>
              {g.keys.map((key) => (
                <StringRow
                  key={key}
                  code={code}
                  name={key}
                  source={view.base[key] ?? ''}
                  value={drafts.get(key) ?? current(key)}
                  dirty={Object.hasOwn(diff, key)}
                  fileValue={defaults ? fallback(key) : null}
                  changed={changedFromFile(key)}
                  revertable={differingSet.has(key)}
                  onRevert={() => revertRow(key)}
                  error={errors.get(key)}
                  canEdit={canEdit}
                  setInput={(el) => {
                    if (el) inputs.current.set(key, el);
                    else inputs.current.delete(key);
                  }}
                  onChange={(v) => setDraft(key, v)}
                />
              ))}
            </tbody>
          ))}
        </table>
      </div>
      {confirmAll ? (
        <ConfirmDialog
          title={lt(defaults ? 'strings.revertAllTitle' : 'strings.clearAllTitle')}
          text={ltf(defaults ? 'strings.revertAllText' : 'strings.clearAllText', {
            n: differing.length,
            code,
          })}
          confirmLabel={lt(defaults ? 'strings.revertAllConfirm' : 'strings.clearAllConfirm')}
          onConfirm={revertAll}
          onCancel={() => setConfirmAll(false)}
        />
      ) : null}
      {shownKeys.length === 0 ? <p className={schedule.muted}>{lt('filter.nothing')}</p> : null}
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
            setDrafts(new Map());
            setErrors(new Map());
            flow.setProblem(null);
            flow.announce(lt('save.discarded'));
          }}
        />
      ) : null}
    </form>
  );
}

interface RowProps {
  code: string;
  name: StringKey;
  source: string;
  value: string;
  dirty: boolean;
  /** Value from the built-in file (null = the language has no file). */
  fileValue: string | null;
  /** The saved value differs from the file. */
  changed: boolean;
  /** There is something to return to the file (or to clear). */
  revertable: boolean;
  onRevert: () => void;
  error: string | undefined;
  canEdit: boolean;
  setInput: (el: HTMLInputElement | null) => void;
  onChange: (value: string) => void;
}

/** Esc leaves a field for its tab panel (one place for every editor). */
export const leaveFieldOnEscape = (e: React.KeyboardEvent<HTMLElement>) => {
  if (e.key !== 'Escape') return;
  e.preventDefault();
  e.currentTarget.closest<HTMLElement>('[role="tabpanel"]')?.focus();
};

function StringRow({
  code,
  name,
  source,
  value,
  dirty,
  fileValue,
  changed,
  revertable,
  onRevert,
  error,
  canEdit,
  setInput,
  onChange,
}: RowProps) {
  const id = `str-${code}-${name}`;
  const keyId = `${id}-k`;
  const srcId = `${id}-s`;
  const hintId = `${id}-h`;
  const errId = `${id}-e`;
  const countId = `${id}-c`;
  const max = maxLengthOfString(name);
  // The server counts code points after NFC; the counter does the same.
  const length = [...normText(value)].length;
  const hint = hintOf(name);
  const fromFileId = `${id}-f`;
  const blankFromFile = fileValue !== null && value.trim() === '' && fileValue !== '';
  const near = length >= Math.floor(max * 0.8);
  const describedBy = [
    hint ? hintId : '',
    blankFromFile ? fromFileId : '',
    near ? countId : '',
    error ? errId : '',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <tr>
      <th scope="row" className={styles.srcCell}>
        <span id={srcId} lang="uk" className={styles.src}>
          {source}
        </span>
        <span id={keyId} className={styles.key}>
          {name}
        </span>
      </th>
      <td>
        {canEdit ? (
          <div className={styles.cell}>
            <span className={styles.inputRow}>
              <input
                ref={setInput}
                type="text"
                data-key={name}
                value={value}
                lang={code}
                dir="auto"
                // Native maxLength counts UTF-16 units: room for surrogate pairs, the check counts code points.
                maxLength={max * 2}
                autoComplete="off"
                spellCheck={false}
                aria-labelledby={`${srcId} ${keyId}`}
                aria-describedby={describedBy || undefined}
                aria-invalid={error ? 'true' : undefined}
                onChange={(e) => onChange(e.target.value)}
                onKeyDown={leaveFieldOnEscape}
              />
              {dirty ? <UnsavedDot /> : null}
              {revertable ? (
                <button
                  type="button"
                  data-revert={name}
                  className={schedule.btn}
                  aria-label={ltf(
                    fileValue !== null ? 'strings.rowRevertLabel' : 'strings.rowClearLabel',
                    { name },
                  )}
                  onClick={onRevert}
                >
                  {lt(fileValue !== null ? 'strings.rowRevert' : 'strings.rowClear')}
                </button>
              ) : null}
            </span>
            {changed ? (
              <span className={styles.changedMark}>{lt('strings.changedMark')}</span>
            ) : null}
            {blankFromFile ? (
              <span id={fromFileId} className={styles.hint}>
                {ltf('strings.fromFile', { text: fileValue })}
              </span>
            ) : null}
            {hint ? (
              <span id={hintId} className={styles.hint}>
                {hint}
              </span>
            ) : null}
            {near ? (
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
        ) : value ? (
          <span lang={code} dir="auto" className={styles.readText}>
            {value}
          </span>
        ) : (
          <span className={styles.none}>{lt('notTranslated')}</span>
        )}
      </td>
    </tr>
  );
}

/** "Changed, not saved yet" beside a field: a dot plus text for screen readers. */
export function UnsavedDot() {
  return (
    <span className={styles.dot} title={lt('save.unsavedRow')}>
      <span aria-hidden="true">●</span>
      <span className="sr-only">{lt('save.unsavedRow')}</span>
    </span>
  );
}
