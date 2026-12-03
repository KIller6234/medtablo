import { useCallback, useRef, useState } from 'react';

/**
 * Edits are kept as drafts: the text the user typed (not trimmed, so typing is never rewritten),
 * per key or per row and field. What is sent is a diff: only values whose normalised text differs
 * from what the server holds NOW. A draft equal to the server value is not a change, so after a
 * reload (409) the user's edits survive wherever they still make sense. After a successful save
 * only the drafts that were sent (unchanged since) are dropped: keystrokes typed while the request
 * was in flight stay drafts.
 */

/** Same normalisation the server applies before it compares and stores a value. */
export const normText = (v: string): string => v.normalize('NFC').replace(/\r\n?/g, '\n').trim();

export interface OwnRow<F extends string> {
  id: string;
  own: Partial<Record<F, string | undefined>>;
  /** Ukrainian source: a field without it has nothing to translate. */
  base?: Partial<Record<F, string>>;
}
export type RowDrafts<F extends string> = ReadonlyMap<string, Readonly<Partial<Record<F, string>>>>;
export type RowPatch<F extends string> = { id: string } & Partial<Record<F, string>>;

/**
 * Strings tab: `key -> typed text`; `current(key)` is the effective value the language has now and
 * `fallback(key)` what a blank means (the built-in default of `en`, '' for other languages). A blank
 * over an override is sent as '' (removes it), a blank that changes nothing is no change.
 */
export function diffStrings(
  drafts: ReadonlyMap<string, string>,
  current: (key: string) => string,
  fallback: (key: string) => string = () => '',
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, text] of drafts) {
    const next = normText(text);
    const effective = next === '' ? fallback(key) : next;
    if (effective !== current(key)) out[key] = next;
  }
  return out;
}

/** Removes the string drafts whose text is still exactly what was sent. */
export function dropSentStrings(
  drafts: ReadonlyMap<string, string>,
  sent: Readonly<Record<string, string>>,
): Map<string, string> {
  const next = new Map(drafts);
  for (const [key, value] of Object.entries(sent)) {
    const d = next.get(key);
    if (d !== undefined && normText(d) === value) next.delete(key);
  }
  return next;
}

/** Entity tabs: rows with at least one changed field, only those fields (a blank = delete). */
export function diffRows<F extends string>(
  rows: readonly OwnRow<F>[],
  drafts: RowDrafts<F>,
  fields: readonly F[],
): RowPatch<F>[] {
  const out: RowPatch<F>[] = [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const [id, draft] of drafts) {
    const row = byId.get(id);
    if (!row) continue; // the row is gone (deleted by someone else): nothing to send
    const patch = { id } as RowPatch<F>;
    let changed = false;
    for (const f of fields) {
      const typed = draft[f];
      if (typed === undefined) continue;
      const next = normText(typed);
      if (next !== (row.own[f] ?? '')) {
        (patch as Record<string, string>)[f] = next;
        changed = true;
      }
    }
    if (changed) out.push(patch);
  }
  return out;
}

/** Removes the row/field drafts whose text is still exactly what was sent. */
export function dropSentRows<F extends string>(
  drafts: RowDrafts<F>,
  sent: readonly RowPatch<F>[],
): Map<string, Readonly<Partial<Record<F, string>>>> {
  const next = new Map(drafts);
  for (const p of sent) {
    const d = next.get(p.id);
    if (!d) continue;
    const rest: Partial<Record<F, string>> = { ...d };
    for (const [f, v] of Object.entries(p) as [F | 'id', string][]) {
      if (f === 'id') continue;
      const typed = rest[f];
      if (typed !== undefined && normText(typed) === v) delete rest[f];
    }
    if (Object.keys(rest).length === 0) next.delete(p.id);
    else next.set(p.id, rest);
  }
  return next;
}

export const countFields = (patches: readonly Record<string, unknown>[]): number =>
  patches.reduce((n, p) => n + Object.keys(p).filter((k) => k !== 'id').length, 0);

export interface FillResult {
  filled: number;
  skipped: number;
}

/** Pure part of `fillDrafts`: the new drafts and the counts. */
export function fillInto<F extends string>(
  drafts: RowDrafts<F>,
  rows: readonly OwnRow<F>[],
  patch: Readonly<Record<string, Partial<Record<F, string>>>>,
  options: { overwrite?: boolean } = {},
): FillResult & { next: Map<string, Readonly<Partial<Record<F, string>>>> } {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const next = new Map(drafts);
  let filled = 0;
  let skipped = 0;
  for (const [id, fields] of Object.entries(patch)) {
    const row = byId.get(id);
    if (!row) continue;
    for (const [field, text] of Object.entries(fields) as [F, string | undefined][]) {
      if (text === undefined || normText(text) === '') continue;
      // No Ukrainian text = nothing to translate (the board would never show it).
      if (row.base && normText(row.base[field] ?? '') === '') continue;
      const has = normText(next.get(id)?.[field] ?? row.own[field] ?? '') !== '';
      if (has && !options.overwrite) {
        skipped += 1;
        continue;
      }
      next.set(id, { ...next.get(id), [field]: text } as Partial<Record<F, string>>);
      filled += 1;
    }
  }
  return { next, filled, skipped };
}

/**
 * Draft state of a table of rows. `fillDrafts` is the seam for task 4.4 ("Транслітерувати всіх"):
 * it writes into the drafts only (nothing is saved), by default only into fields that are empty
 * now and have a Ukrainian text, and says how many it filled and how many it left alone because
 * they already had a text. It does nothing when the user may not edit.
 */
export function useRowDrafts<F extends string>(rows: readonly OwnRow<F>[], canEdit = true) {
  const [drafts, setDrafts] = useState<RowDrafts<F>>(new Map());
  const latest = useRef({ drafts, rows, canEdit });
  latest.current = { drafts, rows, canEdit };

  const setField = useCallback((id: string, field: F, value: string) => {
    setDrafts((prev) => {
      const next = new Map(prev);
      next.set(id, { ...next.get(id), [field]: value } as Partial<Record<F, string>>);
      return next;
    });
  }, []);

  const clear = useCallback(() => setDrafts(new Map()), []);

  const dropSent = useCallback(
    (sent: readonly RowPatch<F>[]) => setDrafts((prev) => dropSentRows(prev, sent)),
    [],
  );

  const fillDrafts = useCallback(
    (
      patch: Readonly<Record<string, Partial<Record<F, string>>>>,
      options: { overwrite?: boolean } = {},
    ): FillResult => {
      const now = latest.current;
      if (!now.canEdit) return { filled: 0, skipped: 0 };
      const { filled, skipped } = fillInto(now.drafts, now.rows, patch, options);
      setDrafts((prev) => fillInto(prev, latest.current.rows, patch, options).next);
      return { filled, skipped };
    },
    [],
  );

  return { drafts, setField, clear, dropSent, fillDrafts };
}
