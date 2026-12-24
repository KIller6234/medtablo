import { describe, expect, it } from 'vitest';
import type { FieldDefinition } from '../../fields/schema.js';
import { parseShowMatrix, showExcelTemplate, showExportMatrix } from './excel.js';
import { CULTURE_LIMITS } from './limits.js';

const HEAD = [
  'Подія',
  'Зал',
  'Дата',
  'Початок',
  'Кінець',
  'Ціна',
  'Статус',
  'Коментар',
  'Жанр',
  'Вік',
  'Тривалість, хв',
];
const COLS = [
  'event',
  'venue',
  'date',
  'start',
  'end',
  'price',
  'status',
  'note',
  'kind',
  'age',
  'duration',
] as const;
const row = (over: Partial<Record<(typeof COLS)[number], unknown>> = {}) => {
  const base: Record<string, unknown> = {
    event: 'Лісова пісня',
    venue: 'Велика сцена',
    date: '2026-12-24',
    start: '18:00',
    end: '20:30',
    price: '',
    status: '',
    note: '',
    kind: '',
    age: '',
    duration: '',
    ...over,
  };
  return COLS.map((c) => base[c]);
};
const own: FieldDefinition = {
  key: 'x_link',
  type: 'text',
  label: { uk: 'Посилання', en: 'Link' },
  hint: { uk: '', en: '' },
  required: false,
  showOnBoard: false,
  showInTable: true,
  maxLength: 20,
};

describe('template', () => {
  it('has the columns in order, the required ones starred, own fields last', () => {
    const t = showExcelTemplate([own], 'uk');
    expect(t.data[0]).toEqual([
      'Подія *',
      'Зал *',
      'Дата *',
      'Початок *',
      'Кінець',
      'Ціна',
      'Статус',
      'Коментар',
      'Жанр',
      'Вік',
      'Тривалість, хв',
      'Посилання',
    ]);
    expect(showExcelTemplate([], 'en').data[0]![0]).toBe('Event *');
  });
});

describe('parseShowMatrix', () => {
  it('reads the date in both notations, the status by its label, the event facts', () => {
    const r = parseShowMatrix(
      [],
      [
        HEAD,
        row({
          date: '24.12.2026',
          status: 'Квитків немає',
          price: 'від 200 грн',
          kind: 'Вистава',
          age: '12+',
          duration: 150,
        }),
        row({ date: '2026-12-25', start: '9:00', end: '', status: 'sold_out' }),
      ],
    );
    expect(r.errors).toEqual([]);
    expect(r.shows[0]).toMatchObject({
      event: 'Лісова пісня',
      date: '2026-12-24',
      startTime: '18:00',
      endTime: '20:30',
      status: 'sold_out',
      price: 'від 200 грн',
      kind: 'Вистава',
      age: '12+',
      durationMin: 150,
    });
    // The empty end of the second row is the start plus the duration the first row gives for the event.
    expect(r.shows[1]).toMatchObject({ startTime: '09:00', endTime: '11:30' });
  });
  it('an empty status is null (not given), an empty end without any duration stays empty for the server', () => {
    const r = parseShowMatrix([], [HEAD, row({ end: '' })]);
    expect(r.errors).toEqual([]);
    expect(r.shows[0]).toMatchObject({ status: null, endTime: '' });
  });
  it('an empty file, no header and no rows are reported, not thrown', () => {
    expect(parseShowMatrix([], []).errors[0]!.code).toBe('empty_file');
    expect(parseShowMatrix([], [['a', 'b']]).errors[0]!.code).toBe('header_not_found');
    expect(parseShowMatrix([], [HEAD]).shows).toEqual([]);
  });
  it('a bad row is named by number and field and no show is returned', () => {
    const r = parseShowMatrix(
      [],
      [
        HEAD,
        row(),
        row({ date: '31.02.2026' }),
        row({ start: '25:00' }),
        row({ status: 'нема такого' }),
        row({ event: '' }),
        row({ start: '20:00', end: '19:00' }),
        row({ duration: 5000 }),
        row({ age: 'x'.repeat(40) }),
      ],
    );
    expect(r.shows).toEqual([]);
    const at = (n: number) => r.errors.filter((e) => e.row === n).map((e) => `${e.key}:${e.code}`);
    expect(at(3)).toEqual(['date:bad_date']);
    expect(at(4)).toEqual(['start:bad_time']);
    expect(at(5)).toEqual(['status:not_in_options']);
    expect(at(6)).toEqual(['event:required']);
    expect(at(7)).toEqual(['end:time_order']);
    expect(at(8)).toEqual(['duration:out_of_range']);
    expect(at(9)).toEqual(['age:too_long']);
  });
  it('two rows of one event that disagree on the age, the kind or the duration are refused', () => {
    const r = parseShowMatrix(
      [],
      [
        HEAD,
        row({ age: '12+', kind: 'Вистава' }),
        row({ age: '16+', kind: 'Комедія', duration: 100 }),
        row({ age: '' }),
      ],
    );
    expect(r.errors.map((e) => `${e.row}:${e.key}:${e.code}`)).toEqual([
      '3:kind:event_conflict',
      '3:age:event_conflict',
    ]);
    // An empty cell never conflicts; the case of the title does not make another event.
    expect(
      parseShowMatrix([], [HEAD, row({ age: '12+' }), row({ event: 'ЛІСОВА ПІСНЯ', age: '' })])
        .errors,
    ).toEqual([]);
  });
  it('a formula is read as plain text and control characters are refused', () => {
    const r = parseShowMatrix(
      [],
      [
        HEAD,
        row({ note: '=HYPERLINK("http://x")' }),
        row({ date: '2026-12-25', price: 'a\u0007b' }),
      ],
    );
    expect(r.errors.map((e) => `${e.row}:${e.key}:${e.code}`)).toEqual(['3:price:unsafe_text']);
    expect(parseShowMatrix([], [HEAD, row({ note: '=1+1' })]).shows[0]!.note).toBe('=1+1');
  });
  it('the limit of rows: exactly the limit passes, one more is refused', () => {
    const body = (n: number) =>
      Array.from({ length: n }, (_, i) =>
        row({
          date: '2026-12-24',
          start: `${String(i % 24).padStart(2, '0')}:00`,
          end: '23:59',
          event: `E${i}`,
        }),
      );
    const ok = parseShowMatrix([], [HEAD, ...body(CULTURE_LIMITS.importRows)]);
    expect(ok.errors).toEqual([]);
    expect(ok.shows).toHaveLength(CULTURE_LIMITS.importRows);
    const over = parseShowMatrix([], [HEAD, ...body(CULTURE_LIMITS.importRows + 1)]);
    expect(over.errors.some((e) => e.code === 'too_many_rows')).toBe(true);
    expect(over.shows).toEqual([]);
  });
  it('own fields are columns of the file and are validated', () => {
    const matrix = [
      [...HEAD, 'Посилання'],
      [...row(), 'abc'],
      [...row({ date: '2026-12-25' }), 'x'.repeat(30)],
    ];
    const r = parseShowMatrix([own], matrix);
    expect(r.errors.map((e) => `${e.row}:${e.key}:${e.code}`)).toEqual(['3:x_link:too_long']);
    expect(parseShowMatrix([own], [matrix[0]!, matrix[1]!]).shows[0]!.extra).toEqual({
      x_link: 'abc',
    });
  });
});

describe('showExportMatrix', () => {
  const s = {
    event: '=SUM(A1)',
    venue: 'Зал',
    date: '2026-12-24',
    startTime: '18:00',
    endTime: '19:00',
    price: '+100',
    status: 'cancelled' as const,
    note: '@x',
    kind: 'Вистава',
    age: '12+',
    durationMin: 60,
    extra: { x_link: '-1' },
  };
  it('writes the status as its label and defuses every text that starts like a formula', () => {
    const m = showExportMatrix([own], [s], 'uk');
    expect(m[0]![0]).toBe('Подія');
    expect(m[1]).toEqual([
      "'=SUM(A1)",
      'Зал',
      '2026-12-24',
      '18:00',
      '19:00',
      "'+100",
      'Скасовано',
      "'@x",
      'Вистава',
      '12+',
      '60',
      "'-1",
    ]);
    expect(showExportMatrix([], [s], 'en')[1]![6]).toBe('Cancelled');
  });
  it('an exported file is read back to the same shows', () => {
    const back = parseShowMatrix(
      [own],
      showExportMatrix(
        [own],
        [{ ...s, event: 'Лісова', price: '100', note: '', extra: { x_link: 'abc' } }],
        'uk',
      ),
    );
    expect(back.errors).toEqual([]);
    expect(back.shows[0]).toMatchObject({
      event: 'Лісова',
      status: 'cancelled',
      durationMin: 60,
      age: '12+',
      extra: { x_link: 'abc' },
    });
  });
});
