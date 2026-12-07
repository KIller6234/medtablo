import { describe, expect, it } from 'vitest';
import {
  BUILTIN_STRINGS,
  MAX_LANGUAGE_NAME,
  STRING_KEYS,
  STRING_MAX_LENGTH,
  languageCodeParamSchema,
  languageCreateSchema,
  languageUpdateSchema,
  maxLengthOfString,
  planStringsPatch,
  stringsPatchSchema,
} from '../index.js';

describe('languageCreateSchema', () => {
  it.each([
    ['de', 'de'],
    ['DE', 'de'],
    ['pt-br', 'pt-BR'],
    ['zh-hant-tw', 'zh-Hant-TW'],
    ['  pl  ', 'pl'],
    ['fil', 'fil'],
  ])('canonicalises code %j to %j', (raw, code) => {
    const r = languageCreateSchema.safeParse({ code: raw, name: 'X' });
    expect(r.success && r.data.code).toBe(code);
  });

  it.each([
    '',
    'e',
    'german',
    'de_DE',
    'de-',
    'de DE',
    '__proto__',
    'constructor',
    'de-u-co-phonebk',
    'a'.repeat(40),
    '12',
    'de\u0000',
    'д',
  ])('rejects code %j', (code) => {
    expect(languageCreateSchema.safeParse({ code, name: 'X' }).success).toBe(false);
  });

  it('rejects a non-string code and unknown fields', () => {
    for (const code of [1, null, ['de'], { a: 1 }, undefined]) {
      expect(languageCreateSchema.safeParse({ code, name: 'X' }).success).toBe(false);
    }
    for (const extra of [
      { builtin: true },
      { strings: {} },
      { organizationId: 'x' },
      { enabled: 1 },
    ]) {
      expect(languageCreateSchema.safeParse({ code: 'de', name: 'X', ...extra }).success).toBe(
        false,
      );
    }
  });

  it('name: trimmed, NFC, 1..80, no control/bidi characters', () => {
    const ok = (name: string) => languageCreateSchema.safeParse({ code: 'de', name });
    expect(ok('  Deutsch ').success && ok('  Deutsch ').data?.name).toBe('Deutsch');
    expect(ok('Café')).toMatchObject({ success: true, data: { name: 'Café' } });
    expect(ok('a'.repeat(MAX_LANGUAGE_NAME)).success).toBe(true);
    expect(ok('a'.repeat(MAX_LANGUAGE_NAME + 1)).success).toBe(false);
    expect(ok('   ').success).toBe(false);
    expect(ok('').success).toBe(false);
    for (const bad of ['a‮b', 'a​b', 'a\nb', 'a\u0000b', 'ab'])
      expect(ok(bad).success, JSON.stringify(bad)).toBe(false);
  });
});

describe('languageCodeParamSchema (route parameter)', () => {
  it('keeps the exact stored form and refuses anything outside the pattern', () => {
    expect(languageCodeParamSchema.parse('pt-BR')).toBe('pt-BR');
    for (const bad of ['', 'PT', '__proto__', 'a/b', 'de%2F', 'x'.repeat(36)]) {
      expect(languageCodeParamSchema.safeParse(bad).success, bad).toBe(false);
    }
  });
});

describe('languageUpdateSchema', () => {
  it('needs at least one known field, nothing else', () => {
    expect(languageUpdateSchema.safeParse({}).success).toBe(false);
    expect(languageUpdateSchema.safeParse({ enabled: false }).success).toBe(true);
    expect(languageUpdateSchema.safeParse({ name: ' Polski ' })).toMatchObject({
      success: true,
      data: { name: 'Polski' },
    });
    expect(languageUpdateSchema.safeParse({ code: 'x' }).success).toBe(false);
    expect(languageUpdateSchema.safeParse({ builtin: false }).success).toBe(false);
    expect(languageUpdateSchema.safeParse({ enabled: 'yes' }).success).toBe(false);
  });
});

describe('stringsPatchSchema (shape only)', () => {
  it('accepts a record of strings and refuses everything else', () => {
    expect(stringsPatchSchema.safeParse({ strings: { doctor: 'Arzt' } }).success).toBe(true);
    expect(stringsPatchSchema.safeParse({ strings: {} }).success).toBe(false);
    expect(stringsPatchSchema.safeParse({ strings: { doctor: 5 } }).success).toBe(false);
    expect(stringsPatchSchema.safeParse({ strings: { doctor: null } }).success).toBe(false);
    expect(stringsPatchSchema.safeParse({ strings: ['x'] }).success).toBe(false);
    expect(stringsPatchSchema.safeParse({ strings: { a: 'x' }, extra: 1 }).success).toBe(false);
    expect(stringsPatchSchema.safeParse({}).success).toBe(false);
  });
  it('bounds the number of keys and the raw length', () => {
    const many = Object.fromEntries(Array.from({ length: 201 }, (_, i) => [`k${i}`, 'x']));
    expect(stringsPatchSchema.safeParse({ strings: many }).success).toBe(false);
    expect(stringsPatchSchema.safeParse({ strings: { doctor: 'x'.repeat(5000) } }).success).toBe(
      false,
    );
  });
});

describe('planStringsPatch', () => {
  const plan = (code: string, own: unknown, patch: Record<string, string>) =>
    planStringsPatch(code, own, patch);

  it('has a limit for every day key (12) and the catalogue default otherwise', () => {
    for (const k of ['day1', 'day2', 'day3', 'day4', 'day5'] as const) {
      expect(STRING_MAX_LENGTH[k]).toBe(12);
    }
    expect(maxLengthOfString('doctor')).toBe(500);
    expect(maxLengthOfString('day3')).toBe(12);
  });

  it('every built-in default passes its own checks (the editor may send them back)', () => {
    for (const code of ['uk', 'en'] as const) {
      const r = plan(code, {}, { ...BUILTIN_STRINGS[code] });
      expect(r.errors, code).toEqual([]);
    }
  });

  it('merges per key: other keys of the stored row stay', () => {
    const r = plan('de', { doctor: 'Arzt', name: 'Name' }, { cab: 'Raum' });
    expect(r).toMatchObject({ errors: [], next: { doctor: 'Arzt', name: 'Name', cab: 'Raum' } });
    expect(r.changed).toBe(1);
  });

  it('"" and whitespace remove the override', () => {
    const r = plan('de', { doctor: 'Arzt', name: 'Name' }, { doctor: '', name: '   ' });
    expect(r.next).toEqual({});
    expect(r.changed).toBe(2);
  });

  it('removing a key that has no override, or saving the same value, changes nothing', () => {
    expect(plan('de', { doctor: 'Arzt' }, { name: '' }).changed).toBe(0);
    expect(plan('de', { doctor: 'Arzt' }, { doctor: 'Arzt' }).changed).toBe(0);
    expect(plan('de', { doctor: 'Arzt' }, { doctor: ' Arzt ' }).changed).toBe(0);
  });

  it('a value equal to the built-in default is stored as no override (built-in codes only)', () => {
    const en = plan('en', {}, { doctor: BUILTIN_STRINGS.en.doctor });
    expect(en.next).toEqual({});
    expect(en.changed).toBe(0);
    const enDrop = plan('en', { doctor: 'Physician' }, { doctor: BUILTIN_STRINGS.en.doctor });
    expect(enDrop.next).toEqual({});
    expect(enDrop.changed).toBe(1);
    // For a custom language a text equal to the Ukrainian one is still the customer's translation.
    const de = plan('de', {}, { doctor: BUILTIN_STRINGS.uk.doctor });
    expect(de.next).toEqual({ doctor: BUILTIN_STRINGS.uk.doctor });
  });

  it('applies NFC before comparing and storing', () => {
    const r = plan('de', {}, { doctor: 'Café' });
    expect(r.next).toEqual({ doctor: 'Café' });
  });

  it('refuses unknown keys, __proto__ and non-string values, all or nothing', () => {
    const patch = JSON.parse('{"doctor":"Arzt","bogus":"x","__proto__":"y","constructor":"z"}');
    const r = plan('de', {}, patch);
    expect(r.errors.map((e) => `${e.key}:${e.reason}`).sort()).toEqual([
      '__proto__:unknown_key',
      'bogus:unknown_key',
      'constructor:unknown_key',
    ]);
    expect(r.changed).toBe(0);
    expect(Object.prototype).not.toHaveProperty('doctor');
  });

  it('checks placeholders: a lost, invented or doubled-name placeholder is an error', () => {
    expect(plan('de', {}, { page: 'Seite {p} von {n}' }).errors).toEqual([]);
    expect(plan('de', {}, { page: 'Seite' }).errors).toEqual([
      { key: 'page', reason: 'placeholders' },
    ]);
    expect(plan('de', {}, { page: 'Seite {p} von {n} {x}' }).errors[0]?.reason).toBe(
      'placeholders',
    );
    expect(plan('de', {}, { floorTitle: '{n}. Etage' }).errors).toEqual([]);
    expect(plan('de', {}, { floorTitle: 'Etage' }).errors[0]?.reason).toBe('placeholders');
    expect(plan('de', {}, { doctor: 'Arzt {n}' }).errors[0]?.reason).toBe('placeholders');
  });

  it('checks locale with Intl', () => {
    expect(plan('de', {}, { locale: 'de-DE' }).errors).toEqual([]);
    expect(plan('de', {}, { locale: 'not a locale!' }).errors).toEqual([
      { key: 'locale', reason: 'locale' },
    ]);
    expect(plan('de', {}, { locale: 'de_DE' }).errors[0]?.reason).toBe('locale');
  });

  it('bounds day names to 12 and other strings to 500 characters', () => {
    expect(plan('de', {}, { day1: 'a'.repeat(12) }).errors).toEqual([]);
    expect(plan('de', {}, { day1: 'a'.repeat(13) }).errors).toEqual([
      { key: 'day1', reason: 'too_long' },
    ]);
    expect(plan('de', {}, { empty: 'a'.repeat(500) }).errors).toEqual([]);
    expect(plan('de', {}, { empty: 'a'.repeat(501) }).errors[0]?.reason).toBe('too_long');
    // Length is counted after NFC: 12 composed letters typed with combining marks fit.
    expect(plan('de', {}, { day2: 'é'.repeat(12) }).errors).toEqual([]);
  });

  it('refuses control, bidi and zero-width characters (also a newline)', () => {
    for (const bad of ['a‮b', 'a​b', 'a\nb', 'a\u0000b', 'ab']) {
      expect(plan('de', {}, { doctor: bad }).errors, JSON.stringify(bad)).toEqual([
        { key: 'doctor', reason: 'unsafe' },
      ]);
    }
  });

  it('reports every bad key and writes nothing when one is bad', () => {
    const r = plan('de', { doctor: 'Arzt' }, { name: 'Name', page: 'x', day1: 'a'.repeat(20) });
    expect(r.errors).toHaveLength(2);
    expect(r.next).toEqual({ doctor: 'Arzt' });
    expect(r.changed).toBe(0);
  });

  it('tolerates a damaged stored row', () => {
    for (const own of [null, 'x', 5, [], { bogus: 'x', doctor: 7 }]) {
      expect(plan('de', own, { doctor: 'Arzt' }).next).toEqual({ doctor: 'Arzt' });
    }
  });

  it('knows every catalogue key', () => {
    const all = Object.fromEntries(STRING_KEYS.map((k) => [k, BUILTIN_STRINGS.uk[k]]));
    expect(plan('de', {}, all).errors).toEqual([]);
  });
});
