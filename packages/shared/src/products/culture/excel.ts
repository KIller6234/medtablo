// Excel of the shows (ADR 0053, ADR 0004): the matrix of the template and of the export, and the check of an
// uploaded matrix by the show schema of the core (СФ-1). The browser reads and writes the `.xlsx` file;
// nothing here touches a binary file.
import {
  buildExcelTemplate,
  parseExcelRows,
  safeCell,
  type ExcelIssue,
  type ExcelParseResult,
} from '../../fields/excel.js';
import { FIELD_LIMITS, type FieldDefinition, type FieldSchemaDoc } from '../../fields/schema.js';
import { endFromDuration } from './derive.js';
import { CULTURE_LIMITS, SHOW_STATUSES, type ShowStatus } from './limits.js';
import { CULTURE_SHOW_SCHEMA } from './schema.js';

/** The schema of a show record with the own fields of the venue (never required) appended. */
export function showSchemaWith(custom: readonly FieldDefinition[]): FieldSchemaDoc {
  const room = FIELD_LIMITS.fields - CULTURE_SHOW_SCHEMA.fields.length;
  return { v: 1, fields: [...CULTURE_SHOW_SCHEMA.fields, ...custom.slice(0, room)] };
}

export function showExcelTemplate(custom: readonly FieldDefinition[], lang: 'uk' | 'en') {
  return buildExcelTemplate(showSchemaWith(custom), lang);
}

export interface ShowImportRow {
  row: number;
  event: string;
  venue: string;
  date: string;
  startTime: string;
  /** `''` = the file gives none and no row of this event gives a duration: the server asks the stored event. */
  endTime: string;
  price: string;
  /** `null` = the cell is empty: a new show is `scheduled`, a stored one keeps its status. */
  status: ShowStatus | null;
  note: string;
  kind: string;
  age: string;
  durationMin: number | null;
  extra: Record<string, string | number | null>;
}
export interface CultureIssue extends Omit<ExcelIssue, 'code'> {
  code: string;
}
export interface ShowParseResult extends Omit<ExcelParseResult, 'records' | 'errors'> {
  shows: ShowImportRow[];
  errors: CultureIssue[];
}

interface EventFacts {
  kind: string;
  age: string;
  duration: number | null;
}

/**
 * Rows of a matrix as shows. Every bad row is listed (number and field) and then NO show is returned (all or
 * nothing). Two rows of one event that name different kinds, ages or durations are `event_conflict`.
 */
export function parseShowMatrix(
  custom: readonly FieldDefinition[],
  matrix: readonly (readonly unknown[])[],
): ShowParseResult {
  const res = parseExcelRows(showSchemaWith(custom), matrix, {
    maxRows: CULTURE_LIMITS.importRows,
  });
  const { records, errors, ...rest } = res;
  const issues: CultureIssue[] = [...errors];
  const add = (e: CultureIssue) => {
    if (issues.length < 100) issues.push(e);
  };
  const facts = new Map<string, EventFacts>();
  const rows: ShowImportRow[] = [];
  for (const { row, values } of records) {
    const num = (k: string) => (typeof values[k] === 'number' ? (values[k] as number) : null);
    const str = (k: string) => (typeof values[k] === 'string' ? (values[k] as string) : '');
    const extra: Record<string, string | number | null> = {};
    for (const [k, v] of Object.entries(values)) if (k.startsWith('x_')) extra[k] = v;
    const r: ShowImportRow = {
      row,
      event: String(values.event),
      venue: String(values.venue),
      date: String(values.date),
      startTime: String(values.start),
      endTime: str('end'),
      price: str('price'),
      status: SHOW_STATUSES.includes(values.status as ShowStatus)
        ? (values.status as ShowStatus)
        : null,
      note: str('note'),
      kind: str('kind'),
      age: str('age'),
      durationMin: num('duration'),
      extra,
    };
    if (r.endTime !== '' && r.startTime >= r.endTime) add({ row, key: 'end', code: 'time_order' });
    // An event is described by the rows that give a kind, an age or a duration; they must agree.
    const key = r.event.toLowerCase();
    const prev = facts.get(key);
    const given: EventFacts = { kind: r.kind, age: r.age, duration: r.durationMin };
    if (prev) {
      for (const [field, k] of [
        ['kind', 'kind'],
        ['age', 'age'],
        ['duration', 'duration'],
      ] as const) {
        const a = prev[field];
        const b = given[field];
        const empty = b === null || b === '';
        if (!empty && a !== null && a !== '' && a !== b)
          add({ row, key: k, code: 'event_conflict' });
      }
      facts.set(key, {
        kind: prev.kind || r.kind,
        age: prev.age || r.age,
        duration: prev.duration ?? r.durationMin,
      });
    } else facts.set(key, given);
    rows.push(r);
  }
  // An empty end is the start plus the duration the file gives for the event (the server also knows the stored one).
  for (const r of rows) {
    if (r.endTime === '') {
      const e = endFromDuration(r.startTime, facts.get(r.event.toLowerCase())?.duration);
      if (e !== null) r.endTime = e;
    }
  }
  issues.sort((a, b) => a.row - b.row);
  return { ...rest, errors: issues, shows: issues.length > 0 ? [] : rows };
}

export interface ExportShow {
  event: string;
  venue: string;
  date: string;
  startTime: string;
  endTime: string;
  price: string;
  status: ShowStatus;
  note: string;
  kind: string;
  age: string;
  durationMin: number | null;
  extra: Record<string, unknown>;
}

/** The matrix of an export: every text goes through `safeCell` (a formula never survives as one). */
export function showExportMatrix(
  custom: readonly FieldDefinition[],
  shows: readonly ExportShow[],
  lang: 'uk' | 'en',
): string[][] {
  const schema = showSchemaWith(custom);
  const head = schema.fields.map((f) => safeCell(f.label[lang]));
  const optionLabel = (f: FieldDefinition, v: string) =>
    f.options?.find((o) => o.value === v)?.label[lang] ?? v;
  const body = shows.map((s) =>
    schema.fields.map((f) => {
      const byKey: Record<string, unknown> = {
        event: s.event,
        venue: s.venue,
        date: s.date,
        start: s.startTime,
        end: s.endTime,
        price: s.price,
        status: s.status,
        note: s.note,
        kind: s.kind,
        age: s.age,
        duration: s.durationMin,
      };
      const raw = f.key in byKey ? byKey[f.key] : s.extra[f.key];
      const text = raw === null || raw === undefined ? '' : String(raw);
      return safeCell(f.type === 'select' ? optionLabel(f, text) : text);
    }),
  );
  return [head, ...body];
}
