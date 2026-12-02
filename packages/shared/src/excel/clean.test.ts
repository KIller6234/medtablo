import { describe, expect, it } from 'vitest';
import { cleanCell, cleanHours, cleanNote, parseFloorCell } from './clean.js';

describe('cleanCell', () => {
  it.each([
    ['Хирург - \nортопед', 'Хирург-ортопед'],
    ['Зав. \nотделением', 'Зав. отделением'],
    ['Уварова\nОксана Алексеевна', 'Уварова Оксана Алексеевна'],
    ['  a \t b  ', 'a b'],
    ['', ''],
    [null, ''],
    [undefined, ''],
    [28, '28'],
    ['28 а', '28 а'],
    [0, '0'],
  ])('%j -> %j', (input, out) => expect(cleanCell(input)).toEqual({ ok: true, value: out }));

  it.each([[new Date()], [true], [false], [{}], [[1]], [Number.NaN], [Infinity]])(
    'rejects non-text value %j',
    (input) => expect(cleanCell(input)).toEqual({ ok: false, reason: 'invalid_cell' }),
  );

  it('rejects text longer than the cell limit without touching it', () => {
    expect(cleanCell('x'.repeat(1001))).toEqual({ ok: false, reason: 'cell_too_long' });
    expect(cleanCell('x'.repeat(1000)).ok).toBe(true);
    expect(cleanCell('x'.repeat(1_000_000))).toEqual({ ok: false, reason: 'cell_too_long' });
  });
});

describe('cleanHours', () => {
  it.each([
    ['00:00 - 00:00', ''],
    ['0:00-0:00', ''],
    ['00:00 – 00:00', ''],
    ['08:00 - 14:00', '08:00 - 14:00'],
    ['8-14', '8-14'],
    ['', ''],
  ])('%j -> %j', (input, out) => expect(cleanHours(input)).toBe(out));
});

describe('cleanNote', () => {
  it.each([
    ['', '', null],
    ['00:00 - 00:00', '', null],
    ['Каб. 5', 'Каб. 5', null],
    ['немає прийому', '', true],
    ['Немає прийому', '', true],
    ['НЕМАЄ ПРИЙОМУ.', '', true],
    ['немає прийому. У відпустці', 'У відпустці', true],
    ['немає прийому; У відпустці', 'У відпустці', true],
    ['немає прийому до п’ятниці', 'немає прийому до п’ятниці', null],
  ])('%j -> note %j isOff %j', (input, note, isOff) =>
    expect(cleanNote(input)).toEqual({ note, isOff }),
  );
});

describe('parseFloorCell', () => {
  it.each([
    ['', { ok: true, value: null }],
    ['2', { ok: true, value: 2 }],
    ['-1', { ok: true, value: -1 }],
    ['0', { ok: true, value: 0 }],
    ['2 поверх', { ok: false }],
    ['2.5', { ok: false }],
    ['1000', { ok: false }],
    ['999', { ok: true, value: 999 }],
    ['-99', { ok: true, value: -99 }],
    ['-100', { ok: false }],
    ['-0', { ok: true, value: 0 }],
    ['abc', { ok: false }],
  ])('%j', (input, out) => expect(parseFloorCell(input)).toEqual(out));
});
