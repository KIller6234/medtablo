import { describe, expect, it } from 'vitest';
import { buildExcelTemplate, FIELD_EXCEL_LIMITS, parseExcelRows, safeCell } from './excel.js';
import { sample } from './fixtures.js';
import { fieldSchemaDocSchema } from './schema.js';

const head = buildExcelTemplate(sample, 'uk').data[0]!;

describe('template', () => {
  it('has the labels of the language and a star on required ones', () => {
    expect(head[0]).toBe('Назва *');
    expect(head[1]).toBe('Кабінет');
    expect(buildExcelTemplate(sample, 'en').data[0]![0]).toBe('Title *');
    expect(head).toHaveLength(sample.fields.length);
  });
  it('has a hint sheet with a row per field, all text', () => {
    const { hints } = buildExcelTemplate(sample, 'uk');
    expect(hints).toHaveLength(sample.fields.length + 1);
    expect(hints[1]).toEqual(['title', 'Назва', 'Текст', 'так', 'до 20 символів', '']);
    expect(hints[3]![4]).toContain('від 0 до 500');
    expect(hints[6]![4]).toBe('Варіанти: lecture, lab');
    expect(hints.flat().every((c) => typeof c === 'string')).toBe(true);
  });
  it('an empty schema gives an empty header', () => {
    expect(buildExcelTemplate({ v: 1, fields: [] }, 'en').data).toEqual([[]]);
  });
});

describe('parse', () => {
  const row = (...cells: unknown[]) => cells;
  const body = [
    head,
    row('Алгебра', '12', 30.5, '8:30', '2026-09-01', 'Лекція', '', 'https://example.org'),
  ];

  it('reads a good row by the header and maps a select label to its value', () => {
    const r = parseExcelRows(sample, body);
    expect(r.errors).toEqual([]);
    expect(r.records).toEqual([
      {
        row: 2,
        values: {
          title: 'Алгебра',
          room: '12',
          places: 30.5,
          start: '08:30',
          day: '2026-09-01',
          kind: 'lecture',
          photo: null,
          site: 'https://example.org',
        },
      },
    ]);
  });
  it('finds the header below some title rows and by key or English label', () => {
    const r = parseExcelRows(sample, [['Розклад осінь'], [], ['title', 'Room'], ['Фізика', '55']]);
    expect(r.errors).toEqual([]);
    expect(r.records[0]).toMatchObject({ row: 4, values: { title: 'Фізика', room: '55' } });
  });
  it('skips empty rows and reports the sheet row of an error', () => {
    const r = parseExcelRows(sample, [
      head,
      [],
      ['', '  ', null],
      ['Хімія', 'x', 900],
      ['Біо', '12'],
    ]);
    expect(r.rowCount).toBe(2);
    expect(r.records.map((x) => x.row)).toEqual([5]);
    expect(r.errors).toEqual([
      { row: 4, key: 'room', code: 'too_short' },
      { row: 4, key: 'places', code: 'out_of_range' },
    ]);
  });
  it('a missing required column or a duplicated one stops the file', () => {
    expect(parseExcelRows(sample, [['Кабінет'], ['1']]).errors).toEqual([
      { row: 1, key: 'title', code: 'column_missing' },
    ]);
    expect(parseExcelRows(sample, [['Foo'], ['1']]).errors[0]).toEqual({
      row: 0,
      key: null,
      code: 'header_not_found',
    });
    expect(parseExcelRows(sample, [['Кабінет', 'room'], ['1']]).errors).toEqual([
      { row: 1, key: 'room', code: 'column_duplicate' },
      { row: 1, key: 'title', code: 'column_missing' },
    ]);
    expect(parseExcelRows(sample, []).errors[0]!.code).toBe('empty_file');
  });
  it('refuses dates, booleans and objects in cells, and a cell longer than the limit', () => {
    const r = parseExcelRows(sample, [
      head,
      [new Date(), 1],
      [true, 1],
      ['x'.repeat(FIELD_EXCEL_LIMITS.cell + 1)],
    ]);
    expect(r.errors.map((e) => e.code)).toEqual(['invalid_cell', 'invalid_cell', 'cell_too_long']);
    expect(r.records).toEqual([]);
  });
  it('keeps a formula as text and does not evaluate it', () => {
    const r = parseExcelRows(sample, [head, ['=HYPERLINK("http://evil","x")']]);
    expect(r.records).toEqual([]);
    expect(r.errors[0]).toEqual({ row: 2, key: 'title', code: 'too_long' });
    const ok = parseExcelRows(sample, [head, ['=1+1']]);
    expect(ok.records[0]!.values.title).toBe('=1+1');
  });
  it('limits the rows, the issues and the columns', () => {
    const many = [head, ...Array.from({ length: FIELD_EXCEL_LIMITS.rows }, (_v, i) => [`t${i}`])];
    expect(parseExcelRows(sample, many).records).toHaveLength(FIELD_EXCEL_LIMITS.rows);
    const tooMany = [
      head,
      ...Array.from({ length: FIELD_EXCEL_LIMITS.rows + 1 }, (_v, i) => [`t${i}`]),
    ];
    expect(parseExcelRows(sample, tooMany).errors.at(-1)!.code).toBe('too_many_rows');
    const huge = Array.from({ length: 40_000 }, () => ['x']);
    expect(parseExcelRows(sample, huge).errors[0]!.code).toBe('too_many_rows');
    const broken = [head, ...Array.from({ length: 300 }, () => ['x'.repeat(30)])];
    const r = parseExcelRows(sample, broken);
    expect(r.errors).toHaveLength(FIELD_EXCEL_LIMITS.issues);
    expect(r.truncated).toBe(true);
    const wide = Array.from({ length: FIELD_EXCEL_LIMITS.columns * 2 + 1 }, () => 'title');
    expect(parseExcelRows(sample, [wide]).errors[0]!.code).toBe('too_many_columns');
  });
});

describe('safeCell', () => {
  it('prefixes what a spreadsheet could read as a formula', () => {
    for (const v of ['=1', '+1', '-1', '@a', '\tx', '\rx']) expect(safeCell(v)).toBe(`'${v}`);
    expect(safeCell('Алгебра')).toBe('Алгебра');
  });
});

describe('safeCell round trip (S2)', () => {
  it('a text the export prefixed comes back as it was, once; a plain apostrophe stays', () => {
    for (const v of ['-5', '+380 44 1', '=x', '@a', "'plain", "'-x"]) {
      const rows = parseExcelRows(sample, [head, [safeCell(v)]]);
      expect(rows.errors).toEqual([]);
      expect(rows.records[0]!.values.title).toBe(v);
    }
  });
});

describe('hostile input', () => {
  it('a header cell of thousands of spaces and stars is cheap and never matches', () => {
    const evil = ' '.repeat(5000) + '*' + ' '.repeat(5000) + 'x';
    const start = performance.now();
    const r = parseExcelRows(sample, [[evil, '*'.repeat(5000), ' '.repeat(5000)], ['a']]);
    expect(performance.now() - start).toBeLessThan(200);
    expect(r.errors[0]?.code).toBe('header_not_found');
  });
  it('a long select cell is cheap', () => {
    const start = performance.now();
    parseExcelRows(sample, [head, ['t', '', '', '', '', ' '.repeat(5000) + 'x', '', '']]);
    expect(performance.now() - start).toBeLessThan(200);
  });
  it('a label that starts like a formula is written safe and still found as the header', () => {
    const doc = fieldSchemaDocSchema.parse({
      v: 1,
      fields: [
        {
          key: 'f',
          type: 'text',
          label: { uk: '=Назва', en: '+Name' },
          hint: { uk: '@x', en: '' },
        },
      ],
    });
    const t = buildExcelTemplate(doc, 'uk');
    expect(t.data[0]![0]).toBe("'=Назва");
    expect(t.hints[1]![1]).toBe("'=Назва");
    expect(t.hints[1]![5]).toBe("'@x");
    const r = parseExcelRows(doc, [t.data[0]!, ['v']]);
    expect(r.errors).toEqual([]);
    expect(r.records[0]!.values).toEqual({ f: 'v' });
  });
});
