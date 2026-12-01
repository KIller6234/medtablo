import { IMPORT_LIMITS, type ImportIssue, type ImportRow } from '../schemas/doctor-import.js';
import { FLOOR_LIMITS } from '../schemas/floor.js';
import { DAYS_COUNT } from '../schemas/doctor.js';
import { cleanCell, cleanHours, cleanNote, parseFloorCell } from './clean.js';
import { COLUMN_NAMES, issue } from './messages.js';

export interface ParseResult {
  rows: ImportRow[];
  errors: ImportIssue[];
  warnings: ImportIssue[];
  errorsTruncated: boolean;
}

type Matrix = readonly (readonly unknown[])[];

const HEADER_SCAN_ROWS = 30;
const NAME_HEADER_RE = /піб|фио/i;
const FLOOR_HEADER_RE = /поверх|этаж/i;
const HEADER_HINT =
  'Не знайдено рядок заголовка: потрібні колонки Лікар, ПІБ, № каб., (Поверх), Пн–Пт, Примітка';

const textOf = (v: unknown) => (typeof v === 'string' ? v : '');

/** Where the columns are: positional like the prototype (spec, name, cabinet, [floor], Mon-Fri, note). */
interface Layout {
  hasFloor: boolean;
  /** First weekday column. */
  d0: number;
  noteCol: number;
  /** Every column that is read, computed once. */
  cells: number[];
}

const fail = (e: ImportIssue): ParseResult => ({
  rows: [],
  errors: [e],
  warnings: [],
  errorsTruncated: false,
});

function layoutFor(hasFloor: boolean): Layout {
  const d0 = hasFloor ? 4 : 3;
  return {
    hasFloor,
    d0,
    noteCol: d0 + DAYS_COUNT,
    cells: [
      0,
      1,
      2,
      ...(hasFloor ? [3] : []),
      ...Array.from({ length: DAYS_COUNT + 1 }, (_v, k) => d0 + k),
    ],
  };
}

/** Finds the header row (the one with a "ПІБ" cell) among the first rows and derives the layout. */
function findHeader(matrix: Matrix): { index: number; layout: Layout } | ParseResult {
  let index = -1;
  for (let i = 0; i < Math.min(matrix.length, HEADER_SCAN_ROWS); i++) {
    if (matrix[i]!.some((c) => NAME_HEADER_RE.test(textOf(c)))) {
      index = i;
      break;
    }
  }
  if (index < 0) return fail(issue('header_not_found', null, HEADER_HINT));
  const header = matrix[index]!;
  const hasFloor = FLOOR_HEADER_RE.test(textOf(header[3]));
  if (!hasFloor && header.some((c, i) => i !== 3 && FLOOR_HEADER_RE.test(textOf(c)))) {
    return fail(
      issue(
        'floor_invalid',
        null,
        'Колонка «Поверх» має бути четвертою, одразу після «№ каб.»',
        'floor',
      ),
    );
  }
  return { index, layout: layoutFor(hasFloor) };
}

type RowRead =
  { kind: 'blank' } | { kind: 'bad'; error: ImportIssue } | { kind: 'cells'; cleaned: string[] };

/** Cleans the cells of one sheet row; the first bad cell makes the whole row "bad". */
function readRow(raw: readonly unknown[], sheetRow: number, layout: Layout): RowRead {
  const cleaned: string[] = [];
  let blank = true;
  for (const col of layout.cells) {
    const r = cleanCell(raw[col]);
    if (!r.ok) {
      return {
        kind: 'bad',
        error:
          r.reason === 'cell_too_long'
            ? issue(
                'cell_too_long',
                sheetRow,
                `текст у клітинці задовгий (понад ${IMPORT_LIMITS.cell} символів)`,
              )
            : issue('invalid_cell', sheetRow, 'клітинка містить дату чи інше значення, не текст'),
      };
    }
    cleaned[col] = r.value;
    if (r.value !== '') blank = false;
  }
  return blank ? { kind: 'blank' } : { kind: 'cells', cleaned };
}

type RowBuild = { row: ImportRow } | { warning: ImportIssue } | { error: ImportIssue };

function buildRow(cleaned: string[], sheetRow: number, layout: Layout): RowBuild {
  const name = cleaned[1] ?? '';
  if (name === '') {
    return {
      warning: issue('name_missing', sheetRow, `порожнє «${COLUMN_NAMES.name}», рядок пропущено`),
    };
  }
  let floor: number | null = null;
  if (layout.hasFloor) {
    const f = parseFloorCell(cleaned[3] ?? '');
    if (!f.ok) {
      return {
        error: issue(
          'floor_invalid',
          sheetRow,
          `поверх має бути цілим числом від ${FLOOR_LIMITS.floorMin} до ${FLOOR_LIMITS.floorMax}, наприклад 2`,
          'floor',
        ),
      };
    }
    floor = f.value;
  }
  const { note, isOff } = cleanNote(cleaned[layout.noteCol] ?? '');
  return {
    row: {
      row: sheetRow,
      spec: cleaned[0] ?? '',
      name,
      cabinet: cleaned[2] ?? '',
      floor,
      hours: Array.from({ length: DAYS_COUNT }, (_v, k) =>
        cleanHours(cleaned[layout.d0 + k] ?? ''),
      ),
      note,
      isOff,
    },
  };
}

function summarize(rows: ImportRow[], errors: ImportIssue[], warnings: ImportIssue[]): ParseResult {
  const warn = warnings.slice(0, IMPORT_LIMITS.issues);
  if (errors.length > 0) {
    return {
      rows: [],
      errors: errors.slice(0, IMPORT_LIMITS.issues),
      warnings: warn,
      errorsTruncated: errors.length > IMPORT_LIMITS.issues,
    };
  }
  if (rows.length === 0) {
    return {
      rows: [],
      errors: [issue('empty_file', null, 'У файлі немає жодного лікаря')],
      warnings: warn,
      errorsTruncated: false,
    };
  }
  return { rows, errors: [], warnings: warn, errorsTruncated: false };
}

/**
 * Turns the first sheet of the schedule template (an array of rows of raw cell values) into import
 * rows. Pure: no Excel library, no I/O. All row problems are collected; nothing is thrown for bad
 * data. The row-count limit is checked first, on the raw matrix, before any cell is cleaned.
 */
export function parseScheduleMatrix(matrix: Matrix): ParseResult {
  if (matrix.length === 0) return fail(issue('empty_file', null, 'У файлі немає жодного лікаря'));
  if (matrix.length > IMPORT_LIMITS.scanRows) {
    return fail(
      issue(
        'too_many_rows',
        null,
        `У файлі понад ${IMPORT_LIMITS.scanRows} рядків: розділіть таблицю`,
      ),
    );
  }
  const header = findHeader(matrix);
  if (!('layout' in header)) return header;

  const rows: ImportRow[] = [];
  const errors: ImportIssue[] = [];
  const warnings: ImportIssue[] = [];
  let nonBlank = 0;
  for (let i = header.index + 1; i < matrix.length; i++) {
    const sheetRow = i + 1;
    const read = readRow(matrix[i]!, sheetRow, header.layout);
    if (read.kind === 'blank') continue;
    nonBlank++;
    if (read.kind === 'bad') {
      errors.push(read.error);
      continue;
    }
    if (nonBlank > IMPORT_LIMITS.rows) {
      return fail(
        issue(
          'too_many_rows',
          null,
          `У файлі понад ${IMPORT_LIMITS.rows} лікарів: розділіть таблицю`,
        ),
      );
    }
    const built = buildRow(read.cleaned, sheetRow, header.layout);
    if ('row' in built) rows.push(built.row);
    else if ('warning' in built) warnings.push(built.warning);
    else errors.push(built.error);
  }
  return summarize(rows, errors, warnings);
}
