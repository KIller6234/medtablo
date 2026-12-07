import { describe, expect, it } from 'vitest';
import {
  DOCTOR_LIMITS,
  FLOOR_LIMITS,
  ORGANIZATION_LIMITS,
  applyTranslationPatch,
  cleanTranslations,
  countTranslationFields,
  localized,
  removeLanguageFromTranslations,
  translationsPatchSchema,
} from '../index.js';

describe('cleanTranslations (tolerant read)', () => {
  it('keeps valid known fields of valid languages, normalised', () => {
    expect(
      cleanTranslations(
        { en: { spec: ' Surgeon ', name: 'Café', note: 'x' }, de: { spec: 'Chirurg' } },
        'doctor',
      ),
    ).toEqual({ en: { spec: 'Surgeon', name: 'Café', note: 'x' }, de: { spec: 'Chirurg' } });
  });

  it('treats blank and whitespace as missing and drops empty language objects', () => {
    expect(cleanTranslations({ en: { spec: '', name: '   ' }, de: {} }, 'doctor')).toEqual({});
  });

  it('never keeps uk, bad codes, unknown fields, wrong types or dangerous keys', () => {
    const raw = JSON.parse(
      '{"uk":{"spec":"x"},"EN":{"spec":"x"},"__proto__":{"spec":"x"},"constructor":{"spec":"x"},' +
        '"de":{"spec":5,"bogus":"x","__proto__":"y","name":"Name"},"fr":"text","pl":null,"it":[1]}',
    );
    const out = cleanTranslations(raw, 'doctor');
    expect(out).toEqual({ de: { name: 'Name' } });
    expect(Object.keys(out)).toEqual(['de']);
  });

  it('drops values that break the limits or contain unsafe characters, keeps the rest of the row', () => {
    const out = cleanTranslations(
      {
        en: {
          spec: 'a'.repeat(DOCTOR_LIMITS.spec + 1),
          name: 'a‮b',
          note: 'fine',
        },
      },
      'doctor',
    );
    expect(out).toEqual({ en: { note: 'fine' } });
  });

  it('tolerates any garbage as the whole value', () => {
    for (const raw of [null, undefined, 'x', 3, true, [], [{ en: {} }], () => 1]) {
      expect(cleanTranslations(raw, 'doctor')).toEqual({});
      expect(cleanTranslations(raw, 'floor')).toEqual({});
      expect(cleanTranslations(raw, 'organization')).toEqual({});
    }
  });

  it('is per kind: floor has name and shelter, organization has name and subtitle', () => {
    expect(cleanTranslations({ en: { name: 'N', shelter: 'S', spec: 'x' } }, 'floor')).toEqual({
      en: { name: 'N', shelter: 'S' },
    });
    expect(
      cleanTranslations({ en: { name: 'N', subtitle: 'S', note: 'x' } }, 'organization'),
    ).toEqual({ en: { name: 'N', subtitle: 'S' } });
  });

  it('keeps a multi-line shelter, refuses control characters in it', () => {
    expect(cleanTranslations({ en: { shelter: 'Basement\r\nEast wing' } }, 'floor')).toEqual({
      en: { shelter: 'Basement\nEast wing' },
    });
    expect(cleanTranslations({ en: { shelter: 'a\u0000b' } }, 'floor')).toEqual({});
    expect(
      cleanTranslations(
        {
          en: {
            shelter: Array(FLOOR_LIMITS.shelterLines + 1)
              .fill('x')
              .join('\n'),
          },
        },
        'floor',
      ),
    ).toEqual({});
  });

  it('works with localized(): a bad stored value falls back to Ukrainian', () => {
    const tr = cleanTranslations({ en: { name: '  ' }, de: { name: 'Name' } }, 'doctor');
    expect(localized(tr, 'en', 'name', 'Ім’я')).toEqual({ text: 'Ім’я', lang: 'uk' });
    expect(localized(tr, 'de', 'name', 'Ім’я')).toEqual({ text: 'Name', lang: 'de' });
  });
});

describe('applyTranslationPatch', () => {
  it('sets fields of one language and keeps the others', () => {
    const r = applyTranslationPatch(
      { de: { spec: 'Chirurg' } },
      'en',
      { spec: 'Surgeon' },
      'doctor',
    );
    expect(r.changed).toBe(true);
    expect(r.next).toEqual({ de: { spec: 'Chirurg' }, en: { spec: 'Surgeon' } });
  });

  it('merges per field: untouched fields of the language stay', () => {
    const r = applyTranslationPatch(
      { en: { spec: 'Surgeon', name: 'Ivan' } },
      'en',
      { note: 'Mon' },
      'doctor',
    );
    expect(r.next).toEqual({ en: { spec: 'Surgeon', name: 'Ivan', note: 'Mon' } });
  });

  it('blank deletes the field, and an emptied language object is removed', () => {
    const r = applyTranslationPatch(
      { en: { spec: 'Surgeon' }, de: { spec: 'C' } },
      'en',
      { spec: '' },
      'doctor',
    );
    expect(r.next).toEqual({ de: { spec: 'C' } });
    expect(r.changed).toBe(true);
  });

  it('is a no-op when nothing differs (same value, blank on a missing field)', () => {
    expect(
      applyTranslationPatch({ en: { spec: 'S' } }, 'en', { spec: 'S' }, 'doctor').changed,
    ).toBe(false);
    expect(applyTranslationPatch({}, 'en', { spec: '' }, 'doctor').changed).toBe(false);
    expect(applyTranslationPatch(null, 'en', { name: '' }, 'doctor').changed).toBe(false);
    expect(applyTranslationPatch({ en: { spec: 'S' } }, 'en', {}, 'doctor').changed).toBe(false);
  });

  it('works on a damaged stored value and does not mutate its input', () => {
    for (const raw of [null, 'x', 5, [], { en: 'x' }]) {
      const r = applyTranslationPatch(raw, 'en', { spec: 'S' }, 'doctor');
      expect(r.next).toEqual({ en: { spec: 'S' } });
    }
    const input = { en: { spec: 'S' } };
    applyTranslationPatch(input, 'en', { spec: 'T' }, 'doctor');
    expect(input).toEqual({ en: { spec: 'S' } });
  });

  it('refuses uk, an invalid code and dangerous keys', () => {
    for (const lang of ['uk', 'EN', '__proto__', 'constructor', '']) {
      expect(() => applyTranslationPatch({}, lang, { spec: 'x' }, 'doctor'), lang).toThrow();
    }
  });
});

describe('removeLanguageFromTranslations', () => {
  it('removes one language only and reports whether it changed anything', () => {
    expect(removeLanguageFromTranslations({ en: { a: 'x' }, de: { a: 'y' } }, 'en')).toEqual({
      next: { de: { a: 'y' } },
      changed: true,
    });
    expect(removeLanguageFromTranslations({ de: { a: 'y' } }, 'en').changed).toBe(false);
    expect(removeLanguageFromTranslations(null, 'en').changed).toBe(false);
    expect(removeLanguageFromTranslations('x', 'en').changed).toBe(false);
  });
});

describe('countTranslationFields', () => {
  it('counts Ukrainian base fields that are filled, and how many of them have a translation', () => {
    const base = { spec: 'Хірург', name: 'Іваненко', note: '' };
    expect(
      countTranslationFields('doctor', base, { en: { spec: 'Surgeon', note: 'x' } }, 'en'),
    ).toEqual({
      done: 1,
      total: 2,
    });
    expect(countTranslationFields('doctor', base, {}, 'en')).toEqual({ done: 0, total: 2 });
    expect(countTranslationFields('doctor', base, { en: { spec: '  ' } }, 'en')).toEqual({
      done: 0,
      total: 2,
    });
    expect(
      countTranslationFields(
        'floor',
        { name: '', shelter: 'Підвал' },
        { en: { shelter: 'Basement' } },
        'en',
      ),
    ).toEqual({
      done: 1,
      total: 1,
    });
  });
});

describe('translationsPatchSchema', () => {
  const ok = (v: unknown) => translationsPatchSchema.safeParse(v);

  it('accepts rows with known fields and trims/NFC-normalises them', () => {
    const r = ok({
      doctors: [{ id: 'd1', spec: ' Surgeon ', name: 'Café' }],
      floors: [{ id: 'f1', name: 'First', shelter: 'a\r\nb' }],
      organization: { name: 'Clinic', subtitle: '' },
    });
    expect(r.success && r.data).toEqual({
      doctors: [{ id: 'd1', spec: 'Surgeon', name: 'Café' }],
      floors: [{ id: 'f1', name: 'First', shelter: 'a\nb' }],
      organization: { name: 'Clinic', subtitle: '' },
    });
  });

  it('is strict: unknown fields, uk-only fields and tenant ids are refused', () => {
    expect(ok({ doctors: [{ id: 'd1', cabinet: '5' }] }).success).toBe(false);
    expect(ok({ doctors: [{ id: 'd1', translations: {} }] }).success).toBe(false);
    expect(ok({ floors: [{ id: 'f1', number: 3 }] }).success).toBe(false);
    expect(ok({ organization: { name: 'x', logoUrl: 'y' } }).success).toBe(false);
    expect(ok({ organizationId: 'o' }).success).toBe(false);
    expect(ok({ doctors: [{ spec: 'x' }] }).success).toBe(false);
  });

  it('bounds lengths per field', () => {
    expect(ok({ doctors: [{ id: 'd', spec: 'a'.repeat(DOCTOR_LIMITS.spec) }] }).success).toBe(true);
    expect(ok({ doctors: [{ id: 'd', spec: 'a'.repeat(DOCTOR_LIMITS.spec + 1) }] }).success).toBe(
      false,
    );
    expect(ok({ doctors: [{ id: 'd', name: 'a'.repeat(DOCTOR_LIMITS.name + 1) }] }).success).toBe(
      false,
    );
    expect(ok({ doctors: [{ id: 'd', note: 'a'.repeat(DOCTOR_LIMITS.note + 1) }] }).success).toBe(
      false,
    );
    expect(ok({ floors: [{ id: 'f', name: 'a'.repeat(FLOOR_LIMITS.name + 1) }] }).success).toBe(
      false,
    );
    expect(
      ok({ floors: [{ id: 'f', shelter: 'a'.repeat(FLOOR_LIMITS.shelter + 1) }] }).success,
    ).toBe(false);
    expect(ok({ organization: { name: 'a'.repeat(ORGANIZATION_LIMITS.name + 1) } }).success).toBe(
      false,
    );
  });

  it('refuses unsafe characters and too many shelter lines', () => {
    expect(ok({ doctors: [{ id: 'd', name: 'a‮b' }] }).success).toBe(false);
    expect(ok({ doctors: [{ id: 'd', name: 'a\nb' }] }).success).toBe(false);
    expect(ok({ floors: [{ id: 'f', shelter: 'a\nb' }] }).success).toBe(true);
    expect(ok({ floors: [{ id: 'f', shelter: 'a\u0000b' }] }).success).toBe(false);
    expect(ok({ floors: [{ id: 'f', shelter: Array(7).fill('x').join('\n') }] }).success).toBe(
      false,
    );
  });

  it('bounds row counts, refuses repeated ids and an empty request', () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `d${i}`, spec: 'x' }));
    expect(ok({ doctors: many(2000) }).success).toBe(true);
    expect(ok({ doctors: many(2001) }).success).toBe(false);
    expect(
      ok({ floors: Array.from({ length: 101 }, (_, i) => ({ id: `f${i}`, name: 'x' })) }).success,
    ).toBe(false);
    expect(
      ok({
        doctors: [
          { id: 'd', spec: 'a' },
          { id: 'd', spec: 'b' },
        ],
      }).success,
    ).toBe(false);
    expect(ok({}).success).toBe(false);
  });
});
