// Excel by schema (СФ-1, ADR 0049), the pure part. Per ADR 0004 the browser writes and reads the
// `.xlsx` file; this file only builds the matrices and checks the rows, so it runs in Node, in tests
// and on the server (which receives the parsed matrix as JSON, never a binary file).
import type { FieldDefinition, FieldSchemaDoc } from './schema.js';
import { FIELD_LIMITS } from './schema.js';
import { validateRecord, type FieldError, type FieldValue } from './validate.js';

export const FIELD_EXCEL_LIMITS = {
  rows: 2000,
  columns: FIELD_LIMITS.fields,
  cell: 1000,
  /** Rows above the header the parser looks at for it. */
  headerScan: 30,
  issues: 100,
  bodyBytes: 2 * 1024 * 1024,
} as const;

type Lang = 'uk' | 'en';
const T = {
  uk: {
    key: 'Ключ',
    name: 'Назва',
    type: 'Тип',
    required: "Обов'язкове",
    limits: 'Обмеження',
    hint: 'Підказка',
    yes: 'так',
    no: 'ні',
    types: {
      text: 'Текст',
      number: 'Число',
      time: 'Час (ГГ:ХХ)',
      date: 'Дата (РРРР-ММ-ДД)',
      select: 'Список',
      image: 'Зображення (посилання https)',
      link: 'Посилання (https)',
    },
    upTo: (n: number) => `до ${n} символів`,
    from: (n: number) => `від ${n} символів`,
    range: (a: number, b: number) => `від ${a} до ${b}`,
    decimals: (n: number) => `знаків після коми: ${n}`,
    options: 'Варіанти',
  },
  en: {
    key: 'Key',
    name: 'Name',
    type: 'Type',
    required: 'Required',
    limits: 'Limits',
    hint: 'Hint',
    yes: 'yes',
    no: 'no',
    types: {
      text: 'Text',
      number: 'Number',
      time: 'Time (HH:MM)',
      date: 'Date (YYYY-MM-DD)',
      select: 'List',
      image: 'Image (https link)',
      link: 'Link (https)',
    },
    upTo: (n: number) => `up to ${n} characters`,
    from: (n: number) => `at least ${n} characters`,
    range: (a: number, b: number) => `from ${a} to ${b}`,
    decimals: (n: number) => `decimal places: ${n}`,
    options: 'Options',
  },
} as const;

const header = (f: FieldDefinition, lang: Lang) =>
  safeCell(`${f.label[lang]}${f.required ? ' *' : ''}`);

function limitsText(f: FieldDefinition, lang: Lang): string {
  const t = T[lang];
  const parts: string[] = [];
  if (f.type === 'text') {
    if (f.minLength) parts.push(t.from(f.minLength));
    parts.push(t.upTo(f.maxLength ?? FIELD_LIMITS.textDefault));
  } else if (f.type === 'number') {
    if (f.min !== undefined || f.max !== undefined) {
      parts.push(t.range(f.min ?? -FIELD_LIMITS.numberAbs, f.max ?? FIELD_LIMITS.numberAbs));
    }
    parts.push(t.decimals(f.decimals ?? 0));
  } else if (f.type === 'select') {
    parts.push(`${t.options}: ${(f.options ?? []).map((o) => o.value).join(', ')}`);
  }
  return parts.join('; ');
}

/**
 * The template: `data` is the first sheet (one header row, the user fills the rows below), `hints`
 * the second (one row per field: key, name, type, required, limits, hint). Every cell is a string:
 * nothing here is a formula.
 */
export function buildExcelTemplate(
  schema: FieldSchemaDoc,
  lang: Lang,
): { data: string[][]; hints: string[][] } {
  const t = T[lang];
  return {
    data: [schema.fields.map((f) => header(f, lang))],
    hints: [
      [t.key, t.name, t.type, t.required, t.limits, t.hint],
      ...schema.fields.map((f) => [
        f.key,
        safeCell(f.label[lang]),
        t.types[f.type],
        f.required ? t.yes : t.no,
        limitsText(f, lang),
        safeCell(f.hint[lang]),
      ]),
    ],
  };
}

export type ExcelIssueCode =
  | FieldError['code']
  | 'too_many_rows'
  | 'too_many_columns'
  | 'header_not_found'
  | 'column_missing'
  | 'column_duplicate'
  | 'cell_too_long'
  | 'invalid_cell'
  | 'empty_file';
export interface ExcelIssue {
  /** 1-based row of the sheet; 0 for a problem of the file. */
  row: number;
  key: string | null;
  code: ExcelIssueCode;
}
export interface ExcelParseResult {
  /** Rows without a problem, in order. */
  records: { row: number; values: Record<string, FieldValue> }[];
  /** Rows that had at least one value (valid or not). */
  rowCount: number;
  errors: ExcelIssue[];
  truncated: boolean;
}

/** Longest cell text that is compared with a header or an option; longer never matches (and costs O(1)). */
const NORM_MAX = 200;
const NO_MATCH = '\u0000too-long';
/** Linear: collapses spaces, drops one trailing `*` (the "required" mark), lowercases. */
const norm = (v: string) => {
  if (v.length > NORM_MAX) return NO_MATCH;
  let s = v.replace(/\s+/g, ' ').trim();
  if (s.endsWith('*')) s = s.slice(0, -1).trimEnd();
  return s.toLowerCase();
};

type Matrix = readonly (readonly unknown[])[];

/** Finds the header among the first rows by field label (uk or en) or key; checks every row below. */
export function parseExcelRows(
  schema: FieldSchemaDoc,
  matrix: Matrix,
  options: { maxRows?: number } = {},
): ExcelParseResult {
  const maxRows = options.maxRows ?? FIELD_EXCEL_LIMITS.rows;
  const out: ExcelParseResult = { records: [], rowCount: 0, errors: [], truncated: false };
  const push = (e: ExcelIssue) => {
    if (out.errors.length >= FIELD_EXCEL_LIMITS.issues) out.truncated = true;
    else out.errors.push(e);
  };
  if (matrix.length === 0) {
    push({ row: 0, key: null, code: 'empty_file' });
    return out;
  }
  if (matrix.length > maxRows + FIELD_EXCEL_LIMITS.headerScan) {
    push({ row: 0, key: null, code: 'too_many_rows' });
    return out;
  }
  const names = new Map<string, FieldDefinition>();
  for (const f of schema.fields) {
    for (const n of [f.key, f.label.uk, f.label.en, safeCell(f.label.uk), safeCell(f.label.en)]) {
      const k = norm(n);
      if (!names.has(k)) names.set(k, f);
    }
  }
  const textOf = (c: unknown) => (typeof c === 'string' ? norm(c) : '');
  let headerRow = -1;
  const scan = Math.min(matrix.length, FIELD_EXCEL_LIMITS.headerScan);
  for (let i = 0; i < scan && headerRow < 0; i++) {
    if (matrix[i]!.some((c) => names.has(textOf(c)))) headerRow = i;
  }
  if (headerRow < 0) {
    push({ row: 0, key: null, code: 'header_not_found' });
    return out;
  }
  const head = matrix[headerRow]!;
  if (head.length > FIELD_EXCEL_LIMITS.columns * 2) {
    push({ row: headerRow + 1, key: null, code: 'too_many_columns' });
    return out;
  }
  const columns = new Map<number, FieldDefinition>();
  const claimed = new Set<string>();
  head.forEach((c, col) => {
    const f = names.get(textOf(c));
    if (!f) return;
    if (claimed.has(f.key)) {
      push({ row: headerRow + 1, key: f.key, code: 'column_duplicate' });
      return;
    }
    claimed.add(f.key);
    columns.set(col, f);
  });
  for (const f of schema.fields) {
    if (f.required && !claimed.has(f.key)) {
      push({ row: headerRow + 1, key: f.key, code: 'column_missing' });
    }
  }
  if (out.errors.length > 0) return out;

  for (let r = headerRow + 1; r < matrix.length; r++) {
    const line = matrix[r]!;
    const values: Record<string, unknown> = {};
    let any = false;
    let broken = false;
    for (const [col, f] of columns) {
      const cell = line[col];
      if (cell === null || cell === undefined || cell === '') continue;
      if (typeof cell === 'string') {
        if (cell.length > FIELD_EXCEL_LIMITS.cell) {
          push({ row: r + 1, key: f.key, code: 'cell_too_long' });
          broken = true;
          any = true;
          continue;
        }
        if (cell.trim() === '') continue;
        any = true;
        values[f.key] = f.type === 'select' ? optionValue(f, cell) : unsafeCell(cell);
      } else if (typeof cell === 'number' && Number.isFinite(cell)) {
        any = true;
        // A number typed into a list column (a weekday as 3) is the text of the option value.
        values[f.key] = f.type === 'select' ? optionValue(f, String(cell)) : cell;
      } else {
        push({ row: r + 1, key: f.key, code: 'invalid_cell' });
        broken = true;
        any = true;
      }
    }
    if (!any) continue;
    out.rowCount++;
    if (out.rowCount > maxRows) {
      push({ row: r + 1, key: null, code: 'too_many_rows' });
      break;
    }
    if (broken) continue;
    const res = validateRecord(schema, values);
    if (res.ok) out.records.push({ row: r + 1, values: res.values });
    else for (const e of res.errors) push({ row: r + 1, key: e.key, code: e.code });
  }
  return out;
}

/** A select cell may hold the option value or its label in either language. */
function optionValue(f: FieldDefinition, cell: string): string {
  const k = norm(cell);
  const hit = f.options?.find(
    (o) => o.value === cell.trim() || norm(o.label.uk) === k || norm(o.label.en) === k,
  );
  return hit ? hit.value : cell;
}

/**
 * Makes a string safe to write into a cell that a person may later open: a value that starts like a
 * formula gets a leading apostrophe (as the doctors export does). Used by writers of free text.
 */
export function safeCell(v: string): string {
  // A text that already begins with an apostrophe and a dangerous character is prefixed too, so the import can
  // drop exactly one apostrophe and get the original back.
  return /^'?[=+\-@\t\r]/.test(v) ? `'${v}` : v;
}

/** The reverse of `safeCell`: the one apostrophe the export put before a formula-like start is dropped. */
export function unsafeCell(v: string): string {
  return /^''?[=+\-@\t\r]/.test(v) ? v.slice(1) : v;
}
