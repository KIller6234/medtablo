import { describe, expect, it } from 'vitest';
import type { FieldDefinition } from '../../fields/schema.js';
import {
  departureExcelTemplate,
  departureExportMatrix,
  parseDepartureMatrix,
  type ExportDeparture,
} from './excel.js';

const HEAD = [
  'Маршрут',
  'Зупинка',
  'Платформа',
  'Дні',
  'Дата',
  'Відправлення',
  'Прибуття',
  'Стан',
  'Затримка, хв',
  'Коментар',
  'Перевізник',
  'Вид',
  'Напрямок',
];
const row = (over: Record<number, unknown> = {}): unknown[] => {
  const base: unknown[] = [
    '101',
    'Автовокзал',
    '2',
    'Пн-Пт',
    '',
    '12:30',
    '16:15',
    '',
    '',
    '',
    '',
    '',
    '',
  ];
  for (const [i, v] of Object.entries(over)) base[Number(i)] = v;
  return base;
};
const codes = (m: unknown[][]) =>
  parseDepartureMatrix([], m).errors.map((e) => `${e.row}:${e.key}:${e.code}`);

describe('the departure matrix', () => {
  it('reads a row: names, days, times, route facts', () => {
    const r = parseDepartureMatrix(
      [],
      [HEAD, row({ 10: 'Захід-Транс', 11: 'Автобус', 12: 'Львів' })],
    );
    expect(r.errors).toEqual([]);
    expect(r.departures).toEqual([
      expect.objectContaining({
        row: 2,
        route: '101',
        stop: 'Автовокзал',
        platform: '2',
        days: 31,
        date: null,
        time: '12:30',
        arrive: '16:15',
        status: null,
        delayMin: null,
        carrier: 'Захід-Транс',
        kind: 'bus',
        destination: 'Львів',
      }),
    ]);
  });

  it('accepts the English header, a date instead of days, a time with one digit of hour', () => {
    const r = parseDepartureMatrix(
      [],
      [
        ['Route', 'Stop', 'Days', 'Date', 'Departure'],
        ['7', 'Ринок', '', '24.12.2026', '7:05'],
      ],
    );
    expect(r.errors).toEqual([]);
    expect(r.departures[0]).toMatchObject({ days: 0, date: '2026-12-24', time: '07:05' });
  });

  it('days as a number cell, digits, words', () => {
    const r = parseDepartureMatrix(
      [],
      [HEAD, row({ 3: 12345 }), row({ 3: 'щодня', 5: '13:00' }), row({ 3: 'Сб,Нд', 5: '14:00' })],
    );
    expect(r.departures.map((d) => d.days)).toEqual([31, 127, 96]);
  });

  it('status by its word, a delay implies the status delayed', () => {
    const r = parseDepartureMatrix(
      [],
      [
        HEAD,
        row({ 7: 'Затримка', 8: 15 }),
        row({ 5: '13:00', 8: 20 }),
        row({ 5: '14:00', 7: 'Скасовано' }),
        row({ 5: '15:00', 7: 'Посадка' }),
        row({ 5: '16:00', 7: 'delayed', 8: 5 }),
      ],
    );
    expect(r.errors).toEqual([]);
    expect(r.departures.map((d) => [d.status, d.delayMin])).toEqual([
      ['delayed', 15],
      ['delayed', 20],
      ['cancelled', null],
      ['boarding', null],
      ['delayed', 5],
    ]);
  });

  it('every bad row is listed by number and field, and then nothing is returned', () => {
    const m = [
      HEAD,
      row({ 3: 'будь-коли' }),
      row({ 3: '', 4: '' }),
      row({ 3: 'Пн', 4: '2026-12-24' }),
      row({ 7: 'Затримка' }),
      row({ 7: 'Скасовано', 8: 10 }),
      row({ 5: '25:00' }),
      row({ 1: '' }),
      row({ 7: 'невідомо' }),
      row({ 8: 0 }),
      row({ 8: 1441 }),
    ];
    const r = parseDepartureMatrix([], m);
    expect(r.departures).toEqual([]);
    expect(codes(m)).toEqual([
      '2:days:bad_days',
      '3:days:days_or_date',
      '4:days:days_or_date',
      '5:delay:delay_required',
      '6:delay:delay_status',
      '7:time:bad_time',
      '8:stop:required',
      '9:status:not_in_options',
      '10:delay:out_of_range',
      '11:delay:out_of_range',
    ]);
  });

  it('rows of one route that disagree on the carrier, kind or direction are route_conflict; an empty cell agrees', () => {
    const ok = parseDepartureMatrix(
      [],
      [HEAD, row({ 10: 'А', 12: 'Київ' }), row({ 5: '13:00', 10: '' })],
    );
    expect(ok.errors).toEqual([]);
    const m = [
      HEAD,
      row({ 10: 'А', 11: 'Автобус', 12: 'Київ' }),
      row({ 5: '13:00', 10: 'Б', 11: 'Потяг', 12: 'Львів' }),
    ];
    expect(codes(m)).toEqual([
      '3:carrier:route_conflict',
      '3:kind:route_conflict',
      '3:destination:route_conflict',
    ]);
    // route names are compared without case
    expect(codes([HEAD, row({ 0: 'Ab', 10: 'А' }), row({ 0: 'aB', 5: '13:00', 10: 'Б' })])).toEqual(
      ['3:carrier:route_conflict'],
    );
  });

  it('an empty file, no header, missing required columns, too many rows', () => {
    expect(parseDepartureMatrix([], []).errors[0]?.code).toBe('empty_file');
    expect(
      parseDepartureMatrix(
        [],
        [
          ['a', 'b'],
          ['1', '2'],
        ],
      ).errors[0]?.code,
    ).toBe('header_not_found');
    const missing = parseDepartureMatrix(
      [],
      [
        ['Маршрут', 'Зупинка'],
        ['1', 'x'],
      ],
    );
    expect(missing.errors.map((e) => e.code)).toEqual(['column_missing']);
    const many = [HEAD, ...Array.from({ length: 10_001 }, (_, i) => row({ 0: String(i) }))];
    expect(parseDepartureMatrix([], many).errors.some((e) => e.code === 'too_many_rows')).toBe(
      true,
    );
  });

  it('ten thousand rows are read in one go', () => {
    const rows = Array.from({ length: 10_000 }, (_, i) =>
      row({
        0: `M${i % 400}`,
        5: `${String(i % 24).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}`,
        3: ['Пн-Пт', 'щодня', 'Сб,Нд'][i % 3],
      }),
    );
    const started = Date.now();
    const r = parseDepartureMatrix([], [HEAD, ...rows]);
    expect(r.errors).toEqual([]);
    expect(r.departures).toHaveLength(10_000);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('a formula is plain text, a control character is refused', () => {
    const r = parseDepartureMatrix(
      [],
      [HEAD, row({ 9: '=1+1' }), row({ 5: '13:00', 2: 'a\u0007b' })],
    );
    expect(r.errors.map((e) => e.code)).toEqual(['unsafe_text']);
    const f = parseDepartureMatrix([], [HEAD, row({ 9: '=1+1' })]);
    expect(f.departures[0]!.note).toBe('=1+1');
  });

  it('own fields are columns of the file', () => {
    const custom: FieldDefinition[] = [
      {
        key: 'x_gate',
        type: 'text',
        label: { uk: 'Вихід', en: 'Gate' },
        hint: { uk: '', en: '' },
        required: false,
        showOnBoard: false,
        showInTable: true,
        maxLength: 5,
      },
    ];
    const r = parseDepartureMatrix(custom, [
      [...HEAD, 'Вихід'],
      [...row(), 'A1'],
    ]);
    expect(r.departures[0]!.extra).toEqual({ x_gate: 'A1' });
    expect(
      parseDepartureMatrix(custom, [
        [...HEAD, 'Вихід'],
        [...row(), 'toolong'],
      ]).errors[0],
    ).toMatchObject({ key: 'x_gate', code: 'too_long' });
  });
});

describe('template and export', () => {
  it('the template has the header of the schema with hints', () => {
    const t = departureExcelTemplate([], 'uk');
    expect(t.data[0]!.slice(0, 3)).toEqual(['Маршрут *', 'Зупинка *', 'Платформа']);
    expect(departureExcelTemplate([], 'en').data[0]![5]).toBe('Departure *');
  });

  it('an export goes through safeCell and is read back to the same departures', () => {
    const rows: ExportDeparture[] = [
      {
        route: '=cmd',
        stop: '@x',
        platform: '2',
        days: 31,
        date: null,
        time: '12:30',
        arrive: '',
        status: 'delayed',
        delayMin: 20,
        note: '+1',
        carrier: 'A',
        kind: 'train',
        destination: 'Київ',
        extra: {},
      },
      {
        route: '7',
        stop: 'Ринок',
        platform: '',
        days: 0,
        date: '2026-12-24',
        time: '07:05',
        arrive: '',
        status: 'scheduled',
        delayMin: null,
        note: '',
        carrier: '',
        kind: 'bus',
        destination: '',
        extra: {},
      },
    ];
    const m = departureExportMatrix([], rows, 'uk');
    expect(m[1]![0]).toBe("'=cmd");
    expect(m[1]![1]).toBe("'@x");
    expect(m[1]![3]).toBe('Пн–Пт');
    expect(m[1]![7]).toBe('Затримка');
    const back = parseDepartureMatrix(
      [],
      m.map((r) => r.map((c) => c.replace(/^'/, ''))),
    );
    expect(back.errors).toEqual([]);
    expect(
      back.departures.map((d) => [d.days, d.date, d.time, d.status, d.delayMin, d.kind]),
    ).toEqual([
      [31, null, '12:30', 'delayed', 20, 'train'],
      [0, '2026-12-24', '07:05', 'scheduled', null, 'bus'],
    ]);
  });
});
