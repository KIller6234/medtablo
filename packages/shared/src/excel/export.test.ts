import { describe, expect, it } from 'vitest';
import { buildExportMatrix, EXPORT_HEADER, toTsv } from './export.js';
import { parseScheduleMatrix } from './parse.js';

const floors = [
  { id: 'f2', number: 2, name: 'Другий', shelter: '' },
  { id: 'f1', number: 1, name: 'Перший', shelter: '' },
];
const doc = (over: Record<string, unknown>) => ({
  id: 'd',
  floorId: 'f1',
  spec: 'Терапевт',
  name: 'Іваненко Іван',
  cabinet: '5',
  hours: ['08:00–14:00', '', '', '', ''],
  note: '',
  isOff: false,
  sortOrder: 0,
  ...over,
});

describe('buildExportMatrix', () => {
  it('has the documented header and sorts by floor number then sortOrder', () => {
    const m = buildExportMatrix(
      [
        doc({ id: 'a', floorId: 'f2', name: 'Б', sortOrder: 0 }),
        doc({ id: 'b', floorId: 'f1', name: 'В', sortOrder: 1 }),
        doc({ id: 'c', floorId: 'f1', name: 'Г', sortOrder: 0 }),
        doc({ id: 'd', floorId: null, name: 'Д', sortOrder: 0 }),
      ],
      floors,
    );
    expect(m[0]).toEqual([...EXPORT_HEADER]);
    expect(EXPORT_HEADER).toEqual([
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
    ]);
    expect(m.slice(1).map((r) => r[1])).toEqual(['Г', 'В', 'Б', 'Д']);
    expect(m[1]).toEqual(['Терапевт', 'Г', '5', '1', '08:00–14:00', '', '', '', '', '']);
    expect(m[4]![3]).toBe('');
  });

  it('encodes isOff in the note', () => {
    const m = buildExportMatrix(
      [doc({ isOff: true, note: 'Відпустка' }), doc({ isOff: true, note: '' })],
      floors,
    );
    expect(m[1]![9]).toBe('немає прийому. Відпустка');
    expect(m[2]![9]).toBe('немає прийому');
  });

  it('round-trips through the parser (incl. isOff, floor, en dash hours)', () => {
    const docs = [
      doc({ id: 'a', floorId: 'f1', sortOrder: 0, note: 'Каб. 5 +380', isOff: true }),
      doc({
        id: 'b',
        floorId: 'f2',
        sortOrder: 0,
        name: 'Петренко П.',
        hours: ['', '09:00–13:00', '', '', '17:00–19:30'],
        cabinet: '28 а',
      }),
    ];
    const parsed = parseScheduleMatrix(buildExportMatrix(docs, floors));
    expect(parsed.errors).toEqual([]);
    expect(parsed.rows).toEqual([
      {
        row: 2,
        spec: 'Терапевт',
        name: 'Іваненко Іван',
        cabinet: '5',
        floor: 1,
        hours: ['08:00–14:00', '', '', '', ''],
        note: 'Каб. 5 +380',
        isOff: true,
      },
      {
        row: 3,
        spec: 'Терапевт',
        name: 'Петренко П.',
        cabinet: '28 а',
        floor: 2,
        hours: ['', '09:00–13:00', '', '', '17:00–19:30'],
        note: '',
        isOff: null,
      },
    ]);
  });
});

describe('toTsv', () => {
  it('joins with tabs and newlines', () => {
    expect(
      toTsv([
        ['a', 'b'],
        ['c', ''],
      ]),
    ).toBe('a\tb\nc\t');
  });

  it.each([
    ['=1+1', "'=1+1"],
    ['+380501234567', "'+380501234567"],
    ['-1', "'-1"],
    ['@SUM(A1)', "'@SUM(A1)"],
    ['\tx', "' x"],
    ['\rx', "' x"],
    ['a\tb\nc\r\nd', 'a b c d'],
    ['safe=text', 'safe=text'],
    ['08:00–14:00', '08:00–14:00'],
  ])('escapes %j -> %j', (input, out) => {
    expect(toTsv([[input]])).toBe(out);
  });
});
