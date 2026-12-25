// Excel of the lessons (ADR 0051, ADR 0004): the matrix of the template and of the export, and the
// check of an uploaded matrix by the lesson schema of the core (СФ-1). The browser reads and writes the
// `.xlsx` file; nothing here touches a binary file.
import {
  buildExcelTemplate,
  parseExcelRows,
  safeCell,
  type ExcelIssue,
  type ExcelParseResult,
} from '../../fields/excel.js';
import type { FieldDefinition, FieldSchemaDoc } from '../../fields/schema.js';
import { FIELD_LIMITS } from '../../fields/schema.js';
import {
  EDU_LESSON_SCHEMA,
  EDU_LESSON_SCHEMA_HIGHER,
  EDU_LIMITS,
  lessonsOverlap,
  spanFits,
  type EduMode,
  type WeekKind,
} from './schema.js';

/** The schema of a lesson record with the own fields of the clinic (never required) appended. */
export function lessonSchemaWith(
  custom: readonly FieldDefinition[],
  mode: EduMode = 'school',
  /** A school file with a pair of several bells (kept after a switch from a university) carries the span too. */
  withSpan = false,
): FieldSchemaDoc {
  const spanField = EDU_LESSON_SCHEMA_HIGHER.fields.find((f) => f.key === 'span');
  const base =
    mode === 'higher'
      ? EDU_LESSON_SCHEMA_HIGHER
      : withSpan && spanField
        ? { ...EDU_LESSON_SCHEMA, fields: [...EDU_LESSON_SCHEMA.fields, spanField] }
        : EDU_LESSON_SCHEMA;
  const room = FIELD_LIMITS.fields - base.fields.length;
  return { v: 1, fields: [...base.fields, ...custom.slice(0, room)] };
}

export function lessonExcelTemplate(
  custom: readonly FieldDefinition[],
  lang: 'uk' | 'en',
  mode: EduMode = 'school',
) {
  return buildExcelTemplate(lessonSchemaWith(custom, mode), lang);
}

export interface LessonImportRow {
  row: number;
  group: string;
  weekday: number;
  lessonNumber: number;
  /** Bells the pair takes; 1 in a school. */
  span: number;
  subject: string;
  teacher: string;
  room: string;
  week: WeekKind;
  /** The name of the corpus (branch) as typed; empty = the active one. */
  corpus: string;
  extra: Record<string, string | number | null>;
}

export interface LessonIssue {
  row: number;
  key: string | null;
  code: ExcelIssue['code'] | 'span_range' | 'lesson_overlap';
}
export interface LessonParseResult extends Omit<ExcelParseResult, 'records' | 'errors'> {
  lessons: LessonImportRow[];
  errors: LessonIssue[];
}

/** Rows of a matrix as lessons; `errors` list every bad row (by number and field) and then nothing is imported. */
export function parseLessonMatrix(
  custom: readonly FieldDefinition[],
  matrix: readonly (readonly unknown[])[],
  mode: EduMode = 'school',
): LessonParseResult {
  // A school file may carry the span column too (an export of a school that has pairs of several bells).
  const res = parseExcelRows(lessonSchemaWith(custom, mode, true), matrix, {
    maxRows: EDU_LIMITS.importRows,
  });
  const { records, errors: parseErrors, ...rest } = res;
  const errors: LessonIssue[] = [...parseErrors];
  const lessons = records.map(({ row, values }): LessonImportRow => {
    const extra: Record<string, string | number | null> = {};
    for (const [k, v] of Object.entries(values)) if (k.startsWith('x_')) extra[k] = v;
    return {
      row,
      group: String(values.group),
      weekday: Number(values.weekday),
      lessonNumber: Number(values.lesson),
      span: typeof values.span === 'number' ? values.span : 1,
      subject: String(values.subject),
      teacher: typeof values.teacher === 'string' ? values.teacher : '',
      room: typeof values.room === 'string' ? values.room : '',
      week: (values.week as WeekKind | undefined) ?? 'all',
      corpus: mode === 'higher' && typeof values.corpus === 'string' ? values.corpus : '',
      extra,
    };
  });
  // The pairs of one group (in either kind of institution) must fit the bells and may not cut into each other (the same bells are subgroups).
  const byGroup = new Map<string, LessonImportRow[]>();
  for (const l of lessons) {
    if (!spanFits(l.lessonNumber, l.span)) {
      errors.push({ row: l.row, key: 'span', code: 'span_range' });
      continue;
    }
    const key = l.group.toLowerCase();
    const seen = byGroup.get(key) ?? [];
    if (seen.some((o) => lessonsOverlap(o, l))) {
      errors.push({ row: l.row, key: 'lesson', code: 'lesson_overlap' });
    }
    seen.push(l);
    byGroup.set(key, seen);
  }
  // All or nothing: a file with any problem imports no lesson at all.
  if (errors.length > 0) return { ...rest, errors, lessons: [] };
  return { ...rest, errors, lessons };
}

export interface ExportLesson {
  group: string;
  weekday: number;
  lessonNumber: number;
  span?: number;
  subject: string;
  teacher: string;
  room: string;
  week: WeekKind;
  extra: Record<string, unknown>;
}

/** The matrix of an export: every text goes through `safeCell` (a formula never survives as one). */
export function lessonExportMatrix(
  custom: readonly FieldDefinition[],
  lessons: readonly ExportLesson[],
  lang: 'uk' | 'en',
  mode: EduMode = 'school',
  corpusName = '',
): string[][] {
  // A school keeps its plain columns, unless a pair of several bells exists: a replace must not cut it to one bell.
  const schema = lessonSchemaWith(
    custom,
    mode,
    lessons.some((l) => (l.span ?? 1) > 1),
  );
  const head = schema.fields.map((f) => safeCell(f.label[lang]));
  const optionLabel = (f: FieldDefinition, v: string) =>
    f.options?.find((o) => o.value === v)?.label[lang] ?? v;
  const body = lessons.map((l) =>
    schema.fields.map((f) => {
      const raw: unknown =
        f.key === 'group'
          ? l.group
          : f.key === 'weekday'
            ? String(l.weekday)
            : f.key === 'lesson'
              ? String(l.lessonNumber)
              : f.key === 'span'
                ? String(l.span ?? 1)
                : f.key === 'corpus'
                  ? corpusName
                  : f.key === 'subject'
                    ? l.subject
                    : f.key === 'teacher'
                      ? l.teacher
                      : f.key === 'room'
                        ? l.room
                        : f.key === 'week'
                          ? l.week
                          : l.extra[f.key];
      const s = raw === null || raw === undefined ? '' : String(raw);
      return safeCell(f.type === 'select' ? optionLabel(f, s) : s);
    }),
  );
  return [head, ...body];
}
