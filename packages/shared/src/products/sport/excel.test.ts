import { describe, expect, it } from 'vitest';
import type { FieldDefinition } from '../../fields/schema.js';
import { parseSessionMatrix, sessionExcelTemplate, sessionExportMatrix } from './excel.js';

const HEAD = [
  'Секція',
  'Зал',
  'День тижня',
  'Початок',
  'Кінець',
  'Тренер',
  'Тиждень',
  'Коментар',
  'Вік від',
  'Вік до',
  'Рівень',
];
const COLS = [
  'section',
  'venue',
  'weekday',
  'start',
  'end',
  'coach',
  'week',
  'note',
  'ageFrom',
  'ageTo',
  'level',
] as const;
const row = (over: Partial<Record<(typeof COLS)[number], unknown>> = {}) => {
  const base: Record<string, unknown> = {
    section: 'Плавання',
    venue: 'Басейн',
    weekday: 'Понеділок',
    start: '18:00',
    end: '19:30',
    coach: 'Іваненко',
    week: '',
    note: '',
    ageFrom: '',
    ageTo: '',
    level: '',
    ...over,
  };
  return COLS.map((c) => base[c]);
};
const own: FieldDefinition = {
  key: 'x_price',
  type: 'text',
  label: { uk: 'Ціна', en: 'Price' },
  hint: { uk: '', en: '' },
  required: false,
  showOnBoard: false,
  showInTable: true,
  maxLength: 20,
};

describe('template', () => {
  it('has the columns in order and one hint row per field, own fields last', () => {
    const t = sessionExcelTemplate([own], 'uk');
    expect(t.data[0]).toEqual([
      ...HEAD.slice(0, 3).map((h) =>
        h === 'Секція' ? 'Секція *' : h === 'Зал' ? 'Зал *' : `${h} *`,
      ),
      'Початок *',
      'Кінець *',
      'Тренер',
      'Тиждень',
      'Коментар',
      'Вік від',
      'Вік до',
      'Рівень',
      'Ціна',
    ]);
    expect(t.hints).toHaveLength(13);
    expect(sessionExcelTemplate([], 'en').data[0]![0]).toBe('Section *');
  });
});

describe('parseSessionMatrix', () => {
  it('reads weekday names or numbers, times, parity and the section age', () => {
    const r = parseSessionMatrix(
      [],
      [
        HEAD,
        row({
          weekday: 3,
          start: '9:00',
          week: 'Парний',
          note: 'Беруть м’яч',
          ageFrom: 6,
          ageTo: 9,
          level: 'Початківці',
        }),
      ],
    );
    expect(r.errors).toEqual([]);
    expect(r.sessions[0]).toMatchObject({
      section: 'Плавання',
      weekday: 3,
      startTime: '09:00',
      endTime: '19:30',
      week: 'even',
      ageFrom: 6,
      ageTo: 9,
      level: 'Початківці',
    });
  });
  it('an empty file, no header and no rows are reported, not thrown', () => {
    expect(parseSessionMatrix([], []).errors[0]!.code).toBe('empty_file');
    expect(parseSessionMatrix([], [['a', 'b']]).errors[0]!.code).toBe('header_not_found');
    expect(parseSessionMatrix([], [HEAD]).sessions).toEqual([]);
  });
  it('a bad row is named by number and field and no session is returned', () => {
    const r = parseSessionMatrix(
      [],
      [
        HEAD,
        row(),
        row({ weekday: 'Нікада' }),
        row({ start: '25:00' }),
        row({ start: '19:00', end: '18:00' }),
        row({ ageFrom: 9, ageTo: 6 }),
      ],
    );
    expect(r.sessions).toEqual([]);
    expect(r.errors.map((e) => [e.row, e.key, e.code])).toEqual([
      [3, 'weekday', 'not_in_options'],
      [4, 'start', 'bad_time'],
      [5, 'end', 'time_order'],
      [6, 'age_to', 'age_order'],
    ]);
  });
  it('rows of one section must agree on age and level', () => {
    const r = parseSessionMatrix(
      [],
      [
        HEAD,
        row({ ageFrom: 6, ageTo: 9 }),
        row({ weekday: 'Середа', ageFrom: 7, ageTo: 9 }),
        row({ weekday: 'Четвер' }),
      ],
    );
    expect(r.errors.map((e) => [e.row, e.key, e.code])).toEqual([
      [3, 'age_from', 'section_conflict'],
    ]);
    const same = parseSessionMatrix(
      [],
      [
        HEAD,
        row({ ageFrom: 6, ageTo: 9 }),
        row({ weekday: 'Середа' }),
        row({ weekday: 'Четвер', ageFrom: 6, ageTo: 9 }),
      ],
    );
    expect(same.errors).toEqual([]);
    // Names that differ in case are one section.
    expect(
      parseSessionMatrix(
        [],
        [HEAD, row({ ageFrom: 6 }), row({ section: 'ПЛАВАННЯ', weekday: 'Середа', ageFrom: 7 })],
      ).errors,
    ).toHaveLength(1);
  });
  it('own fields are columns and are checked', () => {
    const h = [...HEAD, 'Ціна'];
    expect(parseSessionMatrix([own], [h, [...row(), '300 грн']]).sessions[0]!.extra).toEqual({
      x_price: '300 грн',
    });
    expect(parseSessionMatrix([own], [h, [...row(), 'x'.repeat(21)]]).errors[0]).toMatchObject({
      key: 'x_price',
    });
  });
  it('control characters are refused; a formula is plain text; 6000 rows pass and 6001 do not', () => {
    expect(parseSessionMatrix([], [HEAD, row({ section: 'a\u0007' })]).errors[0]!.key).toBe(
      'section',
    );
    expect(parseSessionMatrix([], [HEAD, row({ section: '=1+1' })]).sessions[0]!.section).toBe(
      '=1+1',
    );
    const many = (n: number) => [HEAD, ...Array.from({ length: n }, () => row())];
    expect(parseSessionMatrix([], many(6000)).errors).toEqual([]);
    expect(parseSessionMatrix([], many(6001)).errors.map((e) => e.code)).toContain('too_many_rows');
  });
  it('10 000 rows are refused quickly', () => {
    const t = Date.now();
    const r = parseSessionMatrix([], [HEAD, ...Array.from({ length: 10_000 }, () => row())]);
    expect(r.errors[0]!.code).toBe('too_many_rows');
    expect(Date.now() - t).toBeLessThan(2000);
  });
});

describe('export', () => {
  it('writes labels, neutralizes formulas and round-trips through the parser', () => {
    const m = sessionExportMatrix(
      [own],
      [
        {
          section: '=SUM(A1)',
          venue: '+x',
          weekday: 2,
          startTime: '08:00',
          endTime: '09:00',
          coach: '@c',
          week: 'odd',
          note: '-n',
          ageMin: 6,
          ageMax: null,
          level: '',
          extra: { x_price: '=1' },
        },
      ],
      'uk',
    );
    expect(m[1]).toEqual([
      "'=SUM(A1)",
      "'+x",
      'Вівторок',
      '08:00',
      '09:00',
      "'@c",
      'Непарний',
      "'-n",
      '6',
      '',
      '',
      "'=1",
    ]);
    const back = parseSessionMatrix([own], [m[0]!, ['Плавання', 'Басейн', ...m[1]!.slice(2)]]);
    expect(back.errors).toEqual([]);
    expect(back.sessions[0]).toMatchObject({ weekday: 2, week: 'odd', ageFrom: 6, ageTo: null });
  });
});
