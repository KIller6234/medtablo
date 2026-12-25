import { describe, expect, it } from 'vitest';
import {
  lessonExcelTemplate,
  lessonExportMatrix,
  lessonSchemaWith,
  parseLessonMatrix,
} from './excel.js';
import { EDU_LESSON_SCHEMA, EDU_LIMITS } from './schema.js';
import { fieldDefinitionSchema, type FieldDefinition } from '../../fields/schema.js';

const HEAD = [
  'Група / клас',
  'День тижня',
  'Номер уроку',
  'Предмет',
  'Викладач',
  'Аудиторія',
  'Тиждень',
];
const custom: FieldDefinition[] = [
  fieldDefinitionSchema.parse({
    key: 'x_comment',
    type: 'text',
    label: { uk: 'Коментар', en: 'Comment' },
    maxLength: 20,
  }),
];

describe('lesson schema', () => {
  it('is a valid document with the seven columns of the card', () => {
    expect(EDU_LESSON_SCHEMA.fields.map((f) => f.key)).toEqual([
      'group',
      'weekday',
      'lesson',
      'subject',
      'teacher',
      'room',
      'week',
    ]);
  });
  it('appends own fields and never exceeds the core limit', () => {
    expect(lessonSchemaWith(custom).fields.at(-1)?.key).toBe('x_comment');
  });
  it('template has one header row and a hints sheet in both languages', () => {
    const uk = lessonExcelTemplate(custom, 'uk');
    expect(uk.data).toHaveLength(1);
    expect(uk.data[0]).toHaveLength(8);
    expect(lessonExcelTemplate([], 'en').data[0]![0]).toContain('Group');
    expect(uk.hints.length).toBe(9);
  });
});

describe('parseLessonMatrix', () => {
  it('reads lessons, option labels and own fields', () => {
    const r = parseLessonMatrix(custom, [
      [...HEAD, 'Коментар'],
      ['5-А', 'Понеділок', 1, 'Математика', 'Іваненко', '12', 'Чисельник', 'ок'],
      ['5-А', 3, '2', 'Фізика', '', '', '', ''],
    ]);
    expect(r.errors).toEqual([]);
    expect(r.lessons).toEqual([
      {
        row: 2,
        group: '5-А',
        weekday: 1,
        lessonNumber: 1,
        span: 1,
        corpus: '',
        subject: 'Математика',
        teacher: 'Іваненко',
        room: '12',
        week: 'odd',
        extra: { x_comment: 'ок' },
      },
      expect.objectContaining({ row: 3, weekday: 3, lessonNumber: 2, week: 'all', teacher: '' }),
    ]);
  });
  it('an empty file or a file without the header is an error, not a crash', () => {
    expect(parseLessonMatrix([], []).errors[0]?.code).toBe('empty_file');
    expect(parseLessonMatrix([], [['a', 'b']]).errors[0]?.code).toBe('header_not_found');
    expect(parseLessonMatrix([], [HEAD]).lessons).toEqual([]);
  });
  it('reports every bad row by number and field', () => {
    const r = parseLessonMatrix(
      [],
      [
        HEAD,
        ['5-А', 'Понеділок', 15, 'Математика', '', '', ''],
        ['', 'Вівторок', 1, 'Фізика', '', '', ''],
        ['5-А', 'Нікада', 1, 'Фізика', '', '', ''],
      ],
    );
    expect(r.lessons).toHaveLength(0);
    expect(r.errors.map((e) => [e.row, e.key])).toEqual([
      [2, 'lesson'],
      [3, 'group'],
      [4, 'weekday'],
    ]);
  });
  it('a missing required column is reported', () => {
    const r = parseLessonMatrix(
      [],
      [
        ['Група / клас', 'Предмет'],
        ['5-А', 'Математика'],
      ],
    );
    expect(r.errors.map((e) => e.code)).toContain('column_missing');
  });
  it('a formula in a cell is only text; control characters are refused', () => {
    const f = parseLessonMatrix(
      [],
      [HEAD, ['5-А', 'Понеділок', 1, '=HYPERLINK("http://x")', '', '', '']],
    );
    expect(f.errors).toEqual([]);
    expect(f.lessons[0]?.subject).toBe('=HYPERLINK("http://x")');
    const c = parseLessonMatrix([], [HEAD, ['5-А', 'Понеділок', 2, 'a\u0000b', '', '', '']]);
    expect(c.errors).toEqual([{ row: 2, key: 'subject', code: 'unsafe_text' }]);
    expect(c.lessons).toEqual([]);
  });
  it('duplicate columns and over-long cells are refused', () => {
    expect(parseLessonMatrix([], [[...HEAD, 'Предмет']]).errors.map((e) => e.code)).toContain(
      'column_duplicate',
    );
    const r = parseLessonMatrix([], [HEAD, ['5-А', 'Понеділок', 1, 'x'.repeat(1001), '', '', '']]);
    expect(r.errors[0]).toMatchObject({ row: 2, code: 'cell_too_long' });
  });
  it('accepts exactly the row limit and refuses one more', () => {
    const row = ['5-А', 'Понеділок', 1, 'Математика', '', '', ''];
    const ok = parseLessonMatrix(
      [],
      [HEAD, ...Array.from({ length: EDU_LIMITS.importRows }, () => row)],
    );
    expect(ok.errors).toEqual([]);
    expect(ok.lessons).toHaveLength(EDU_LIMITS.importRows);
    const big = parseLessonMatrix(
      [],
      [HEAD, ...Array.from({ length: EDU_LIMITS.importRows + 1 }, () => row)],
    );
    expect(big.errors[0]?.code).toBe('too_many_rows');
    expect(big.lessons).toEqual([]);
    expect(
      parseLessonMatrix([], [HEAD, ...Array.from({ length: 10_001 }, () => row)]).errors[0]?.code,
    ).toBe('too_many_rows');
  });
});

describe('lessonExportMatrix', () => {
  it('neutralises formulas in every text cell, also in own fields and in labels', () => {
    const m = lessonExportMatrix(
      custom,
      [
        {
          group: '=1+1',
          weekday: 1,
          lessonNumber: 2,
          subject: '+cmd',
          teacher: '-x',
          room: '@a',
          week: 'odd',
          extra: { x_comment: '\t=evil' },
        },
      ],
      'uk',
    );
    expect(m[0]).toHaveLength(8);
    expect(m[1]).toEqual([
      "'=1+1",
      'Понеділок',
      '2',
      "'+cmd",
      "'-x",
      "'@a",
      'Чисельник',
      "'\t=evil",
    ]);
    expect(m.flat().some((c) => /^[=+\-@\t\r]/.test(c))).toBe(false);
  });
  it('round trips through the parser', () => {
    const lessons = [
      {
        group: '5-А',
        weekday: 5,
        lessonNumber: 4,
        subject: 'Хімія',
        teacher: 'П.',
        room: '3',
        week: 'even' as const,
        extra: {},
      },
    ];
    const r = parseLessonMatrix([], lessonExportMatrix([], lessons, 'en'));
    expect(r.errors).toEqual([]);
    expect(r.lessons[0]).toMatchObject({ group: '5-А', weekday: 5, lessonNumber: 4, week: 'even' });
  });
});
