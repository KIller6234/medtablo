// Excel of the sessions (ADR 0052, ADR 0004): the matrix of the template and of the export, and the check of
// an uploaded matrix by the session schema of the core (СФ-1). The browser reads and writes the `.xlsx`
// file; nothing here touches a binary file.
import {
  buildExcelTemplate,
  parseExcelRows,
  safeCell,
  type ExcelIssue,
  type ExcelParseResult,
} from '../../fields/excel.js';
import { FIELD_LIMITS, type FieldDefinition, type FieldSchemaDoc } from '../../fields/schema.js';
import type { WeekKind } from '../common/calendar.js';
import { SPORT_LIMITS } from './limits.js';
import { SPORT_SESSION_SCHEMA } from './schema.js';

/** The schema of a session record with the own fields of the club (never required) appended. */
export function sessionSchemaWith(custom: readonly FieldDefinition[]): FieldSchemaDoc {
  const room = FIELD_LIMITS.fields - SPORT_SESSION_SCHEMA.fields.length;
  return { v: 1, fields: [...SPORT_SESSION_SCHEMA.fields, ...custom.slice(0, room)] };
}

export function sessionExcelTemplate(custom: readonly FieldDefinition[], lang: 'uk' | 'en') {
  return buildExcelTemplate(sessionSchemaWith(custom), lang);
}

export interface SessionImportRow {
  row: number;
  section: string;
  venue: string;
  weekday: number;
  startTime: string;
  endTime: string;
  coach: string;
  week: WeekKind;
  note: string;
  ageFrom: number | null;
  ageTo: number | null;
  level: string;
  extra: Record<string, string | number | null>;
}
export interface SportIssue extends Omit<ExcelIssue, 'code'> {
  code: string;
}
export interface SessionParseResult extends Omit<ExcelParseResult, 'records' | 'errors'> {
  sessions: SessionImportRow[];
  errors: SportIssue[];
}

/**
 * Rows of a matrix as sessions. Every bad row is listed (number and field) and then NO session is returned
 * (all or nothing). Two rows of one section that name different ages or levels are `section_conflict`.
 */
export function parseSessionMatrix(
  custom: readonly FieldDefinition[],
  matrix: readonly (readonly unknown[])[],
): SessionParseResult {
  const res = parseExcelRows(sessionSchemaWith(custom), matrix, {
    maxRows: SPORT_LIMITS.importRows,
  });
  const { records, errors, ...rest } = res;
  const issues: SportIssue[] = [...errors];
  const sessions: SessionImportRow[] = [];
  const seen = new Map<string, { ageFrom: number | null; ageTo: number | null; level: string }>();
  const add = (e: SportIssue) => {
    if (issues.length < 100) issues.push(e);
  };
  for (const { row, values } of records) {
    const num = (k: string) => (typeof values[k] === 'number' ? (values[k] as number) : null);
    const str = (k: string) => (typeof values[k] === 'string' ? (values[k] as string) : '');
    const extra: Record<string, string | number | null> = {};
    for (const [k, v] of Object.entries(values)) if (k.startsWith('x_')) extra[k] = v;
    const r: SessionImportRow = {
      row,
      section: String(values.section),
      venue: String(values.venue),
      weekday: Number(values.weekday),
      startTime: String(values.start),
      endTime: String(values.end),
      coach: str('coach'),
      week: (values.week as WeekKind | undefined) ?? 'all',
      note: str('note'),
      ageFrom: num('age_from'),
      ageTo: num('age_to'),
      level: str('level'),
      extra,
    };
    if (r.startTime >= r.endTime) add({ row, key: 'end', code: 'time_order' });
    if (r.ageFrom !== null && r.ageTo !== null && r.ageFrom > r.ageTo) {
      add({ row, key: 'age_to', code: 'age_order' });
    }
    // A section is described by the rows that give an age or a level; they must agree.
    const key = r.section.toLowerCase();
    const prev = seen.get(key);
    const given = { ageFrom: r.ageFrom, ageTo: r.ageTo, level: r.level };
    if (prev) {
      for (const [field, k] of [
        ['ageFrom', 'age_from'],
        ['ageTo', 'age_to'],
        ['level', 'level'],
      ] as const) {
        const a = prev[field];
        const b = given[field];
        const empty = b === null || b === '';
        if (!empty && a !== null && a !== '' && a !== b)
          add({ row, key: k, code: 'section_conflict' });
      }
      seen.set(key, {
        ageFrom: prev.ageFrom ?? r.ageFrom,
        ageTo: prev.ageTo ?? r.ageTo,
        level: prev.level || r.level,
      });
    } else seen.set(key, given);
    sessions.push(r);
  }
  issues.sort((a, b) => a.row - b.row);
  return { ...rest, errors: issues, sessions: issues.length > 0 ? [] : sessions };
}

export interface ExportSession {
  section: string;
  venue: string;
  weekday: number;
  startTime: string;
  endTime: string;
  coach: string;
  week: WeekKind;
  note: string;
  ageMin: number | null;
  ageMax: number | null;
  level: string;
  extra: Record<string, unknown>;
}

/** The matrix of an export: every text goes through `safeCell` (a formula never survives as one). */
export function sessionExportMatrix(
  custom: readonly FieldDefinition[],
  sessions: readonly ExportSession[],
  lang: 'uk' | 'en',
): string[][] {
  const schema = sessionSchemaWith(custom);
  const head = schema.fields.map((f) => safeCell(f.label[lang]));
  const optionLabel = (f: FieldDefinition, v: string) =>
    f.options?.find((o) => o.value === v)?.label[lang] ?? v;
  const body = sessions.map((s) =>
    schema.fields.map((f) => {
      const byKey: Record<string, unknown> = {
        section: s.section,
        venue: s.venue,
        weekday: String(s.weekday),
        start: s.startTime,
        end: s.endTime,
        coach: s.coach,
        week: s.week,
        note: s.note,
        age_from: s.ageMin,
        age_to: s.ageMax,
        level: s.level,
      };
      const raw = f.key in byKey ? byKey[f.key] : s.extra[f.key];
      const text = raw === null || raw === undefined ? '' : String(raw);
      return safeCell(f.type === 'select' ? optionLabel(f, text) : text);
    }),
  );
  return [head, ...body];
}
