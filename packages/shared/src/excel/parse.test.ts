import { describe, expect, it } from 'vitest';
import { parseScheduleMatrix } from './parse.js';

const HEAD_RU = [
  'Врач',
  'ФИО',
  '№ каб.',
  'Понедельник',
  'Вторник',
  'Среда',
  'Четверг',
  'Пятница',
  'Примечание',
];
const HEAD_UK = ['Лікар', 'ПІБ', '№ каб.', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Примітка'];
const HEAD_UK_FLOOR = [
  'Лікар',
  'ПІБ',
  '№ каб.',
  'Поверх',
  'Пн',
  'Вт',
  'Ср',
  'Чт',
  'Пт',
  'Примітка',
];
const Z = '00:00 - 00:00';

describe('parseScheduleMatrix', () => {
  it('parses the Russian template shape: line breaks, numeric cabinet, zero hours and note', () => {
    const { rows, errors, warnings } = parseScheduleMatrix([
      HEAD_RU,
      ['Хирург - \nортопед', 'Уварова\nОксана Алексеевна', 28, Z, Z, Z, Z, Z, Z],
      ['Зав. \nотделением', 'Иванов Иван Иванович', '28 а', Z, Z, Z, Z, Z, Z],
    ]);
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
    expect(rows).toEqual([
      {
        row: 2,
        spec: 'Хирург-ортопед',
        name: 'Уварова Оксана Алексеевна',
        cabinet: '28',
        floor: null,
        hours: ['', '', '', '', ''],
        note: '',
        isOff: null,
      },
      expect.objectContaining({ row: 3, spec: 'Зав. отделением', cabinet: '28 а' }),
    ]);
  });

  it('finds the header among the first 30 rows and uses sheet row numbers', () => {
    const matrix: unknown[][] = [
      ['Розклад лікарів'],
      [],
      HEAD_UK,
      ['Терапевт', 'Іваненко І. І.', '5', '8:00 - 14:00', '', '', '', '', ''],
    ];
    const { rows } = parseScheduleMatrix(matrix);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ row: 4, hours: ['8:00 - 14:00', '', '', '', ''] });
  });

  it('reads the optional floor column (index 3) and the off marker', () => {
    const { rows, errors } = parseScheduleMatrix([
      HEAD_UK_FLOOR,
      ['Терапевт', 'А Б В', '1', 2, '08:00–14:00', '', '', '', '', 'немає прийому. Відпустка'],
      ['Терапевт', 'Г Д Е', '1', '', '', '', '', '', '', ''],
    ]);
    expect(errors).toEqual([]);
    expect(rows[0]).toMatchObject({
      floor: 2,
      note: 'Відпустка',
      isOff: true,
      hours: ['08:00–14:00', '', '', '', ''],
    });
    expect(rows[1]).toMatchObject({ floor: null, isOff: null });
  });

  it('reports header_not_found', () => {
    const r = parseScheduleMatrix([
      ['a', 'b'],
      ['c', 'd'],
    ]);
    expect(r.rows).toEqual([]);
    expect(r.errors.map((e) => e.code)).toEqual(['header_not_found']);
    expect(r.errors[0]!.row).toBeNull();
  });

  it('reports empty_file when there are no data rows', () => {
    expect(parseScheduleMatrix([HEAD_UK]).errors.map((e) => e.code)).toEqual(['empty_file']);
    expect(parseScheduleMatrix([HEAD_UK, ['', '', '']]).errors.map((e) => e.code)).toEqual([
      'empty_file',
    ]);
    expect(parseScheduleMatrix([]).errors.map((e) => e.code)).toEqual(['empty_file']);
  });

  it('skips blank rows silently and warns about rows without a name', () => {
    const r = parseScheduleMatrix([
      HEAD_UK,
      ['', '', '', '', '', '', '', '', ''],
      ['Терапевт', '', '5', '', '', '', '', '', ''],
      ['Хірург', 'Петренко П. П.', '6', '', '', '', '', '', ''],
    ]);
    expect(r.rows.map((x) => x.row)).toEqual([4]);
    expect(r.warnings).toEqual([expect.objectContaining({ code: 'name_missing', row: 3 })]);
    expect(r.errors).toEqual([]);
  });

  it('collects all row errors, does not stop at the first', () => {
    const r = parseScheduleMatrix([
      HEAD_UK_FLOOR,
      ['Т', 'А', '1', '2 поверх', '', '', '', '', '', ''],
      ['Т', 'Б', '1', '', new Date(), '', '', '', '', ''],
      ['Т', 'В'.repeat(1001), '1', '', '', '', '', '', '', ''],
      ['Т', 'Г', true, '', '', '', '', '', '', ''],
    ]);
    expect(r.errors.map((e) => [e.row, e.code])).toEqual([
      [2, 'floor_invalid'],
      [3, 'invalid_cell'],
      [4, 'cell_too_long'],
      [5, 'invalid_cell'],
    ]);
    expect(r.errors[0]!.message).toContain('Рядок 2');
    expect(r.rows).toEqual([]);
  });

  it('rejects a floor header that is not at the 4th position', () => {
    const r = parseScheduleMatrix([
      ['Лікар', 'ПІБ', '№ каб.', 'Пн', 'Поверх', 'Вт', 'Ср', 'Чт', 'Пт', 'Примітка'],
      ['Т', 'А', '1'],
    ]);
    expect(r.errors.map((e) => e.code)).toEqual(['floor_invalid']);
  });

  it('refuses more scanned rows than the limit', () => {
    const matrix: unknown[][] = [
      HEAD_UK,
      ...Array.from({ length: 5000 }, (_v, i) => ['Т', `Л ${i}`, '1']),
    ];
    const r = parseScheduleMatrix(matrix);
    expect(r.errors.map((e) => e.code)).toEqual(['too_many_rows']);
    expect(r.rows).toEqual([]);
  });

  it('refuses more than 2000 doctor rows', () => {
    const matrix: unknown[][] = [
      HEAD_UK,
      ...Array.from({ length: 2001 }, (_v, i) => ['Т', `Л ${i}`, '1']),
    ];
    expect(parseScheduleMatrix(matrix).errors.map((e) => e.code)).toEqual(['too_many_rows']);
  });

  it('keeps formula-looking text as plain text', () => {
    const r = parseScheduleMatrix([
      HEAD_UK,
      ['=cmd|calc', '@SUM(A1)', '+1', '=1+1', '', '', '', '', '-2'],
    ]);
    expect(r.rows[0]).toMatchObject({
      spec: '=cmd|calc',
      name: '@SUM(A1)',
      cabinet: '+1',
      note: '-2',
    });
  });

  it('caps the number of reported errors', () => {
    const matrix: unknown[][] = [HEAD_UK, ...Array.from({ length: 1000 }, () => ['Т', 'А', true])];
    const r = parseScheduleMatrix(matrix);
    expect(r.errors.length).toBeLessThanOrEqual(100);
    expect(r.errorsTruncated).toBe(true);
  });

  it('a floor outside the allowed range is a row error, not a request failure', () => {
    const r = parseScheduleMatrix([
      HEAD_UK_FLOOR,
      ['Т', 'А', '1', '-100', '', '', '', '', '', ''],
      ['Т', 'Б', '1', '1000', '', '', '', '', '', ''],
      ['Т', 'В', '1', '-99', '', '', '', '', '', ''],
    ]);
    expect(r.errors.map((e) => [e.row, e.code])).toEqual([
      [2, 'floor_invalid'],
      [3, 'floor_invalid'],
    ]);
  });
});
