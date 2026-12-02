import { describe, expect, it } from 'vitest';
import {
  DOCTOR_LIMITS,
  doctorCreateSchema,
  doctorListQuerySchema,
  doctorPatchSchema,
  doctorReorderSchema,
  normalizeDayHours,
} from './doctor.js';

const base = { floorId: 'f1', spec: 'Хірург', name: 'Іваненко Іван Іванович' };

describe('normalizeDayHours', () => {
  it.each([
    ['08:00–14:00', '08:00–14:00'],
    ['8:00-14:00', '08:00–14:00'],
    ['08:00 — 14:30', '08:00–14:30'],
    ['  09:00–13:00 ', '09:00–13:00'],
    ['', ''],
    ['   ', ''],
  ])('%j -> %j', (input, out) => expect(normalizeDayHours(input)).toBe(out));

  it.each([
    '14:00–08:00',
    '08:00–08:00',
    '24:00–25:00',
    '08:60–09:00',
    '8–14',
    'вихідний',
    '08:00',
  ])('rejects %j', (v) => expect(normalizeDayHours(v)).toBeNull());
});

describe('doctorCreateSchema', () => {
  it('applies defaults and trims', () => {
    const r = doctorCreateSchema.parse({ ...base, spec: '  Хірург  ' });
    expect(r).toMatchObject({ spec: 'Хірург', cabinet: '', note: '', isOff: false });
    expect(r.hours).toEqual(['', '', '', '', '']);
  });

  it('normalises hours and requires exactly 5 days', () => {
    const r = doctorCreateSchema.parse({ ...base, hours: ['8:00-14:00', '', '', '', ''] });
    expect(r.hours[0]).toBe('08:00–14:00');
    expect(doctorCreateSchema.safeParse({ ...base, hours: ['', ''] }).success).toBe(false);
    expect(doctorCreateSchema.safeParse({ ...base, hours: ['x', '', '', '', ''] }).success).toBe(
      false,
    );
  });

  it('rejects unknown fields (translations, organizationId) and empty required fields', () => {
    expect(doctorCreateSchema.safeParse({ ...base, translations: {} }).success).toBe(false);
    expect(doctorCreateSchema.safeParse({ ...base, organizationId: 'x' }).success).toBe(false);
    expect(doctorCreateSchema.safeParse({ ...base, name: '   ' }).success).toBe(false);
    expect(doctorCreateSchema.safeParse({ ...base, spec: 'я'.repeat(121) }).success).toBe(false);
  });
});

describe('doctorPatchSchema', () => {
  it('is partial but not empty and strict', () => {
    expect(doctorPatchSchema.parse({ isOff: true })).toEqual({ isOff: true });
    expect(doctorPatchSchema.safeParse({}).success).toBe(false);
    expect(doctorPatchSchema.safeParse({ translations: {} }).success).toBe(false);
    expect(doctorPatchSchema.safeParse({ sortOrder: 3 }).success).toBe(false);
  });
});

describe('query and reorder', () => {
  it('trims q', () => {
    expect(doctorListQuerySchema.parse({ q: '  кардіо ' })).toEqual({ q: 'кардіо' });
  });
  it('reorder rejects duplicates and empty lists', () => {
    expect(doctorReorderSchema.safeParse({ floorId: 'f', ids: ['a', 'a'] }).success).toBe(false);
    expect(doctorReorderSchema.safeParse({ floorId: 'f', ids: [] }).success).toBe(false);
    expect(doctorReorderSchema.parse({ floorId: 'f', ids: ['a', 'b'] }).ids).toEqual(['a', 'b']);
  });
});

describe('DOCTOR_LIMITS and unsafe text', () => {
  it('limits are the exact boundaries of the schema', () => {
    const ok = {
      ...base,
      spec: 'я'.repeat(DOCTOR_LIMITS.spec),
      name: 'я'.repeat(DOCTOR_LIMITS.name),
      cabinet: '1'.repeat(DOCTOR_LIMITS.cabinet),
      note: 'я'.repeat(DOCTOR_LIMITS.note),
    };
    expect(doctorCreateSchema.safeParse(ok).success).toBe(true);
    for (const key of ['spec', 'name', 'cabinet', 'note'] as const) {
      const bad = { ...ok, [key]: 'я'.repeat(DOCTOR_LIMITS[key] + 1) };
      expect(doctorCreateSchema.safeParse(bad).success, key).toBe(false);
    }
  });

  it.each([
    ['NUL', '\u0000'],
    ['newline inside', 'а\nб'],
    ['tab inside', 'а\tб'],
    ['C1 control', 'а\u0085б'],
    ['RLO', 'а\u202Eб'],
    ['LRE', 'а\u202Aб'],
    ['isolate LRI', 'а\u2066б'],
    ['isolate PDI', 'а\u2069б'],
    ['LRM', 'а\u200Eб'],
    ['RLM', 'а\u200Fб'],
    ['ALM', 'а\u061Cб'],
    ['ZWSP', 'а\u200Bб'],
    ['BOM', 'а\uFEFFб'],
    ['word joiner', 'а\u2060б'],
    ['soft hyphen', 'а\u00ADб'],
    ['line separator inside', 'а\u2028б'],
    ['paragraph separator inside', 'а\u2029б'],
  ])('rejects %s in every text field', (_n, bad) => {
    for (const key of ['spec', 'name', 'cabinet', 'note'] as const) {
      expect(doctorCreateSchema.safeParse({ ...base, [key]: bad }).success, key).toBe(false);
      expect(doctorPatchSchema.safeParse({ [key]: bad }).success, `patch ${key}`).toBe(false);
    }
  });

  it('keeps ordinary Ukrainian text, apostrophes and dashes', () => {
    const r = doctorCreateSchema.parse({
      ...base,
      name: "Кузь’мич-Олексієнко Ія О'Нил ʼ",
      note: '2-й пов.',
    });
    expect(r.name).toBe("Кузь’мич-Олексієнко Ія О'Нил ʼ");
  });
});
