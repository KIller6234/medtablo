// The editor works on a draft of strings (what the inputs hold); it becomes a schema document only
// through the shared validator, so the page and the server apply the same rules.
import {
  fieldSchemaDocSchema,
  FIELD_LIMITS,
  type FieldDefinition,
  type FieldSchemaDoc,
  type FieldType,
} from '@medtablo/shared';

export interface DraftField {
  /** Stable identity of the row (a key can be edited, so it cannot serve). */
  uid: number;
  /** True when the key exists in the saved version: its type is locked. */
  saved: boolean;
  key: string;
  type: FieldType;
  labelUk: string;
  labelEn: string;
  hintUk: string;
  hintEn: string;
  required: boolean;
  showOnBoard: boolean;
  showInTable: boolean;
  minLength: string;
  maxLength: string;
  min: string;
  max: string;
  decimals: string;
  /** One option per line: `value | uk | en`. */
  options: string;
}

let nextUid = 1;

export function fromField(f: FieldDefinition, saved: boolean): DraftField {
  return {
    uid: nextUid++,
    saved,
    key: f.key,
    type: f.type,
    labelUk: f.label.uk,
    labelEn: f.label.en,
    hintUk: f.hint.uk,
    hintEn: f.hint.en,
    required: f.required,
    showOnBoard: f.showOnBoard,
    showInTable: f.showInTable,
    minLength: f.minLength === undefined ? '' : String(f.minLength),
    maxLength: f.maxLength === undefined ? '' : String(f.maxLength),
    min: f.min === undefined ? '' : String(f.min),
    max: f.max === undefined ? '' : String(f.max),
    decimals: f.decimals === undefined ? '' : String(f.decimals),
    options: (f.options ?? []).map((o) => `${o.value} | ${o.label.uk} | ${o.label.en}`).join('\n'),
  };
}

export const fromDoc = (doc: FieldSchemaDoc, saved = true): DraftField[] =>
  doc.fields.map((f) => fromField(f, saved));

/** A new text field with a free key. */
export function newField(existing: readonly DraftField[]): DraftField {
  const used = new Set(existing.map((f) => f.key));
  let n = existing.length + 1;
  while (used.has(`field_${n}`)) n += 1;
  return fromField(
    {
      key: `field_${n}`,
      type: 'text',
      label: { uk: '', en: '' },
      hint: { uk: '', en: '' },
      required: false,
      showOnBoard: false,
      showInTable: true,
    },
    false,
  );
}

const num = (v: string): number | string | undefined => {
  const s = v.trim();
  if (s === '') return undefined;
  return s.length < 20 && /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : s;
};

function parseOptions(text: string): unknown[] | undefined {
  const lines = text.split('\n').filter((l) => l.trim() !== '');
  if (lines.length === 0) return undefined;
  return lines.map((line) => {
    const [value = '', uk = '', en = ''] = line.split('|').map((p) => p.trim());
    return { value, label: { uk, en: en || uk } };
  });
}

/** Only the limits that belong to the type go in: a stale value in a hidden input is dropped. */
export function toDocInput(fields: readonly DraftField[]): unknown {
  return {
    v: 1,
    fields: fields.map((f) => ({
      key: f.key.trim(),
      type: f.type,
      label: { uk: f.labelUk, en: f.labelEn },
      hint: { uk: f.hintUk, en: f.hintEn },
      required: f.required,
      showOnBoard: f.showOnBoard,
      showInTable: f.showInTable,
      ...(f.type === 'text' ? { minLength: num(f.minLength), maxLength: num(f.maxLength) } : {}),
      ...(f.type === 'number'
        ? { min: num(f.min), max: num(f.max), decimals: num(f.decimals) }
        : {}),
      ...(f.type === 'select' ? { options: parseOptions(f.options) } : {}),
    })),
  };
}

export interface DraftProblem {
  /** Index of the field, or -1 for the schema as a whole. */
  index: number;
  /** The property of the field the issue is about (`key`, `label`, `maxLength`, ...). */
  prop: string;
  /** A code of `fieldSchemas.problem.*`. */
  code: string;
}

export type DraftResult =
  { ok: true; doc: FieldSchemaDoc } | { ok: false; problems: DraftProblem[] };

const KNOWN = new Set([
  'key_duplicate',
  'key_reserved',
  'key_prefix_reserved',
  'limit_not_for_type',
  'options_required',
  'options_duplicate',
  'range_inverted',
]);

export function parseDraft(fields: readonly DraftField[]): DraftResult {
  if (fields.length > FIELD_LIMITS.fields) {
    return { ok: false, problems: [{ index: -1, prop: 'fields', code: 'fields' }] };
  }
  const r = fieldSchemaDocSchema.safeParse(toDocInput(fields));
  if (r.success) return { ok: true, doc: r.data };
  const problems: DraftProblem[] = [];
  for (const issue of r.error.issues) {
    const [head, index, prop] = issue.path;
    const idx = head === 'fields' && typeof index === 'number' ? index : -1;
    const p = typeof prop === 'string' ? prop : 'fields';
    const code = KNOWN.has(issue.message)
      ? issue.message
      : [
            'key',
            'label',
            'hint',
            'minLength',
            'maxLength',
            'min',
            'max',
            'decimals',
            'options',
          ].includes(p)
        ? p
        : 'other';
    if (!problems.some((x) => x.index === idx && x.prop === p && x.code === code)) {
      problems.push({ index: idx, prop: p, code });
    }
  }
  return { ok: false, problems };
}

/** Moves a row by one place; returns the same array when it cannot move. */
export function move<T>(list: readonly T[], from: number, by: -1 | 1): T[] {
  const to = from + by;
  if (to < 0 || to >= list.length) return [...list];
  const copy = [...list];
  const [item] = copy.splice(from, 1);
  copy.splice(to, 0, item!);
  return copy;
}
