import { describe, expect, it } from 'vitest';
import {
  BUILTIN_STRINGS,
  cleanStrings,
  countTranslated,
  countTranslatedOf,
  LANGUAGE_CODE_PATTERN,
  MAX_LANGUAGE_CODE,
  MAX_LANGUAGE_NAME,
  DAY_KEYS,
  format,
  makeTranslate,
  placeholdersOf,
  resolveStrings,
  STRING_KEYS,
  STRING_PLACEHOLDERS,
} from './index.js';

describe('key catalogue', () => {
  it('has no duplicate keys across groups', () => {
    expect(new Set(STRING_KEYS).size).toBe(STRING_KEYS.length);
  });

  it.each(['uk', 'en'] as const)('%s has every key, no extra, no empty value', (code) => {
    expect(Object.keys(BUILTIN_STRINGS[code]).sort()).toEqual([...STRING_KEYS].sort());
    for (const k of STRING_KEYS) expect(BUILTIN_STRINGS[code][k].trim(), k).not.toBe('');
  });

  it.each(['uk', 'en'] as const)('%s keeps the same placeholders as the key requires', (code) => {
    for (const k of STRING_KEYS) {
      expect(placeholdersOf(BUILTIN_STRINGS[code][k]).sort(), k).toEqual(
        [...(STRING_PLACEHOLDERS[k] ?? [])].sort(),
      );
    }
  });

  it('keeps the alarm texts of CLAUDE.md verbatim in uk and the skill wording in en', () => {
    const uk = BUILTIN_STRINGS.uk;
    expect([uk.alarmTitle, uk.red, uk.yellow, uk.go, uk.shelter, uk.clear]).toEqual([
      'УВАГА! ОГОЛОШЕНО ПОВІТРЯНУ ТРИВОГУ',
      'ЧЕРВОНИЙ РІВЕНЬ НЕБЕЗПЕКИ',
      'ЖОВТИЙ РІВЕНЬ НЕБЕЗПЕКИ',
      'ПРОСИМО ПРОЙТИ ДО НАЙБЛИЖЧОГО УКРИТТЯ',
      'Найближче укриття:',
      'ВІДБІЙ ПОВІТРЯНОЇ ТРИВОГИ',
    ]);
    const en = BUILTIN_STRINGS.en;
    expect([en.alarmTitle, en.red, en.yellow, en.go, en.shelter, en.clear]).toEqual([
      'ATTENTION! AIR RAID ALERT',
      'RED DANGER LEVEL',
      'YELLOW DANGER LEVEL',
      'PLEASE PROCEED TO THE NEAREST SHELTER',
      'Nearest shelter:',
      'ALL CLEAR',
    ]);
  });

  it('has valid Intl locales and the Mon..Fri keys', () => {
    for (const code of ['uk', 'en'] as const) {
      expect(Intl.getCanonicalLocales(BUILTIN_STRINGS[code].locale)).toHaveLength(1);
    }
    expect(DAY_KEYS.map((k) => BUILTIN_STRINGS.uk[k])).toEqual(['Пн', 'Вт', 'Ср', 'Чт', 'Пт']);
  });
});

describe('cleanStrings', () => {
  it('keeps known non-empty string keys only', () => {
    expect(cleanStrings({ doctor: 'Arzt', bogus: 'x', name: '  ', page: 5, cab: '' })).toEqual({
      doctor: 'Arzt',
    });
  });
  it('tolerates garbage', () => {
    for (const raw of [null, undefined, 'x', 3, [], [1]]) expect(cleanStrings(raw)).toEqual({});
  });
  it('counts translated strings', () => {
    expect(countTranslated({ doctor: 'Arzt', name: '', bogus: 'x' })).toBe(1);
  });
});

describe('resolveStrings (fallback per key)', () => {
  it('an unknown language with no strings is entirely Ukrainian', () => {
    expect(resolveStrings('de')).toEqual(BUILTIN_STRINGS.uk);
    expect(resolveStrings('de', {})).toEqual(BUILTIN_STRINGS.uk);
  });
  it('a partly translated language falls back per key to Ukrainian', () => {
    const de = resolveStrings('de', { doctor: 'Arzt', locale: 'de-DE' });
    expect(de.doctor).toBe('Arzt');
    expect(de.locale).toBe('de-DE');
    expect(de.name).toBe(BUILTIN_STRINGS.uk.name);
  });
  it('en falls back to its built-in text, not to Ukrainian', () => {
    expect(resolveStrings('en', { doctor: 'Physician' })).toMatchObject({
      doctor: 'Physician',
      name: 'Name',
    });
    expect(resolveStrings('en', { name: '' }).name).toBe('Name');
  });
  it('a DB value overrides the built-in one', () => {
    expect(resolveStrings('uk', { none: 'Не приймає' }).none).toBe('Не приймає');
  });
  it('drops a string that loses or invents a placeholder, and a bad locale', () => {
    const s = resolveStrings('de', {
      page: 'Seite',
      floorTitle: '{n}. Etage {x}',
      locale: 'not a locale!',
    });
    expect(s.page).toBe(BUILTIN_STRINGS.uk.page);
    expect(s.floorTitle).toBe(BUILTIN_STRINGS.uk.floorTitle);
    expect(s.locale).toBe('uk-UA');
    expect(resolveStrings('de', { page: 'Seite {p} von {n}' }).page).toBe('Seite {p} von {n}');
  });
});

describe('format / translate', () => {
  it('substitutes placeholders and leaves unknown ones', () => {
    expect(format('Сторінка {p} з {n}', { p: 1, n: 3 })).toBe('Сторінка 1 з 3');
    expect(format('{a} {b}', { a: 'x' })).toBe('x {b}');
    expect(format('{n}')).toBe('{n}');
  });
  it('makeTranslate formats from the strings', () => {
    const t = makeTranslate(BUILTIN_STRINGS.en);
    expect(t('floorTitle', { n: 2 })).toBe('Floor 2');
    expect(t('doctor')).toBe('Doctor');
  });
});

describe('countTranslatedOf (builtin rows hold only overrides)', () => {
  it('counts a built-in language against the catalogue', () => {
    expect(countTranslatedOf('uk', {})).toBe(STRING_KEYS.length);
    expect(countTranslatedOf('en', { doctor: 'Physician' })).toBe(STRING_KEYS.length);
  });
  it('counts only own strings for other languages', () => {
    expect(countTranslatedOf('de', {})).toBe(0);
    expect(countTranslatedOf('de', { doctor: 'Arzt', name: '', bogus: 'x' })).toBe(1);
  });
});

describe('language code limits', () => {
  it('accepts tags and refuses garbage, as the database CHECK does', () => {
    for (const ok of ['uk', 'en', 'de', 'pt-BR', 'zh-Hant-TW'])
      expect(LANGUAGE_CODE_PATTERN.test(ok), ok).toBe(true);
    for (const bad of ['DE', 'german', 'Deutsch!', 'e', '', 'de_DE'])
      expect(LANGUAGE_CODE_PATTERN.test(bad), bad).toBe(false);
    expect(MAX_LANGUAGE_CODE).toBe(35);
    expect(MAX_LANGUAGE_NAME).toBe(80);
  });
});

describe('texts fixed by the owner (R1.7)', () => {
  it('English offline line and the all-clear sub line live in the catalogue', () => {
    expect(BUILTIN_STRINGS.en.offline).toBe('No connection to the server. Reconnecting…');
    expect(BUILTIN_STRINGS.uk.offline).toBe('Немає зв’язку з сервером, повторюємо спробу…');
    expect(BUILTIN_STRINGS.uk.clearSub).toBe('Можна повертатися до черги на прийом');
    expect(BUILTIN_STRINGS.en.shelterStaff).toBe('Ask the staff');
    expect(BUILTIN_STRINGS.uk.shelterStaff).toBe('Уточніть у персоналу');
  });
});
