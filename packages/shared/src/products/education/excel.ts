// Excel of the lessons (ADR 0051, ADR 0004): the matrix of the template and of the export, and the
// check of an uploaded matrix by the lesson schema of the core (СФ-1). The browser reads and writes the
// `.xlsx` file; nothing here touches a binary file.
import {
  buildExcelTemplate,
  parseExcelRows,
  safeCell,
  type ExcelParseResult,
} from '../../fields/excel.js';
import type { FieldDefinition, FieldSchemaDoc } from '../../fields/schema.js';
import { FIELD_LIMITS } from '../../fields/schema.js';
import { EDU_LESSON_SCHEMA, EDU_LIMITS, type WeekKind } from './schema.js';

/** The schema of a lesson record with the own fields of the clinic (never required) appended. */
export function lessonSchemaWith(custom: readonly FieldDefinition[]): FieldSchemaDoc {
  const room = FIELD_LIMITS.fields - EDU_LESSON_SCHEMA.fields.length;
  return { v: 1, fields: [...EDU_LESSON_SCHEMA.fields, ...custom.slice(0, room)] };
}

export function lessonExcelTemplate(custom: readonly FieldDefinition[], lang: 'uk' | 'en') {
  return buildExcelTemplate(lessonSchemaWith(custom), lang);
}

export interface LessonImportRow {
  row: number;
  group: string;
  weekday: number;
  lessonNumber: number;
  subject: string;
  teacher: string;
  room: string;
  week: WeekKind;
  extra: Record<string, string | number | null>;
}

export interface LessonParseResult extends Omit<ExcelParseResult, 'records'> {
  lessons: LessonImportRow[];
}

/** Rows of a matrix as lessons; `errors` list every bad row (by number and field) and then nothing is imported. */
export function parseLessonMatrix(
  custom: readonly FieldDefinition[],
  matrix: readonly (readonly unknown[])[],
): LessonParseResult {
  const res = parseExcelRows(lessonSchemaWith(custom), matrix, {
    maxRows: EDU_LIMITS.importRows,
  });
  const { records, ...rest } = res;
  // All or nothing: a file with any problem imports no lesson at all.
  if (res.errors.length > 0) return { ...rest, lessons: [] };
  const lessons = records.map(({ row, values }): LessonImportRow => {
    const extra: Record<string, string | number | null> = {};
    for (const [k, v] of Object.entries(values)) if (k.startsWith('x_')) extra[k] = v;
    return {
      row,
      group: String(values.group),
      weekday: Number(values.weekday),
      lessonNumber: Number(values.lesson),
      subject: String(values.subject),
      teacher: typeof values.teacher === 'string' ? values.teacher : '',
      room: typeof values.room === 'string' ? values.room : '',
      week: (values.week as WeekKind | undefined) ?? 'all',
      extra,
    };
  });
  return { ...rest, lessons };
}

export interface ExportLesson {
  group: string;
  weekday: number;
  lessonNumber: number;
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
): string[][] {
  const schema = lessonSchemaWith(custom);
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
