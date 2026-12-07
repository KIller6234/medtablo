import { describe, expect, it } from 'vitest';
import enAlert from '../../locales/en/alert.json' with { type: 'json' };
import enBoard from '../../locales/en/board.json' with { type: 'json' };
import enSystem from '../../locales/en/system.json' with { type: 'json' };
import { BUILTIN_STRINGS, STRING_KEYS, STRING_GROUPS, type StringGroup } from '../i18n/index.js';
import {
  LOCALE_FOLDER_LIMITS,
  buildLocaleFiles,
  localeImportRequestSchema,
  parseLocaleFolder,
  planLocaleImport,
} from './locale-folder.js';

const j = (o: unknown) => JSON.stringify(o);
const de = {
  'locales/de/board.json': j({
    doctor: 'Arzt',
    cab: 'Raum',
    day1: 'Mo',
    page: 'Seite {p} von {n}',
  }),
  'locales/de/system.json': j({ loading: 'Laden…' }),
  'locales/de/language.json': j({ code: 'de', name: 'Deutsch' }),
};
const reasons = (r: ReturnType<typeof parseLocaleFolder>) =>
  r.errors.map((e) => `${e.file}|${e.key ?? ''}|${e.reason}`);

describe('parseLocaleFolder: good input', () => {
  it('reads locales/<code>/ files and language.json', () => {
    const r = parseLocaleFolder(de);
    expect(r.errors).toEqual([]);
    expect(r.ignored).toEqual([]);
    expect(r.code).toBe('de');
    expect(r.name).toBe('Deutsch');
    expect(r.strings).toEqual({
      doctor: 'Arzt',
      cab: 'Raum',
      day1: 'Mo',
      page: 'Seite {p} von {n}',
      loading: 'Laden…',
    });
  });

  it('accepts the short <code>/ layout, a BOM and a canonical code with a region', () => {
    const r = parseLocaleFolder({ 'pt-BR/board.json': `\uFEFF${j({ doctor: 'Médico' })}` });
    expect(r.errors).toEqual([]);
    expect(r.code).toBe('pt-BR');
    expect(r.name).toBeNull();
  });

  it('a folder copied from packages/shared/locales/en is a clean set of defaults', () => {
    // The repo files, as a person would zip them (pretty-printed JSON of the three files).
    const files: Record<string, string> = {
      'locales/en/board.json': JSON.stringify(enBoard, null, 2),
      'locales/en/system.json': JSON.stringify(enSystem, null, 2),
      'locales/en/alert.json': JSON.stringify(enAlert, null, 2),
    };
    const r = parseLocaleFolder(files);
    expect(r.errors).toEqual([]);
    expect(Object.keys(r.strings).sort()).toEqual([...STRING_KEYS].sort());
    const plan = planLocaleImport('en', {}, r.strings, 'merge');
    expect(plan.errors).toEqual([]);
    expect(plan.next).toEqual({}); // equal to the defaults = no overrides stored
    expect(plan.added + plan.changed + plan.cleared).toBe(0);
    expect(plan.unchanged).toBe(STRING_KEYS.length);
  });
});

describe('parseLocaleFolder: path errors', () => {
  it.each([
    ['../de/board.json', 'path_unsafe'],
    ['locales/../board.json', 'path_unsafe'],
    ['/etc/de/board.json', 'path_unsafe'],
    ['C:/de/board.json', 'path_unsafe'],
    ['locales\\de\\board.json', 'path_unsafe'],
    ['./de/board.json', 'path_unsafe'],
    ['locales//de/board.json', 'path_unsafe'],
    ['de/board.json\u0000.txt', 'path_unsafe'],
    ['board.json', 'no_folder'],
    ['locales/de/x/board.json', 'no_folder'],
  ])('refuses %j (%s)', (path, reason) => {
    const r = parseLocaleFolder({ [path]: j({ doctor: 'x' }) });
    expect(r.errors.map((e) => e.reason)).toContain(reason);
  });

  it('echoes hostile names only in a stripped, cut form', () => {
    const r = parseLocaleFolder({ [`../${'<script>\u202e'.repeat(30)}.json`]: '{}' });
    const shown = r.errors[0]!.file;
    expect(shown.length).toBeLessThanOrEqual(100);
    expect(shown).not.toMatch(/[<>\u202e]/);
  });

  it('refuses a folder whose name is not the canonical code', () => {
    expect(reasons(parseLocaleFolder({ 'locales/pt-br/board.json': '{}' }))).toEqual([
      'pt-br||folder_name',
    ]);
    expect(reasons(parseLocaleFolder({ 'locales/DE/board.json': '{}' }))).toEqual([
      'DE||folder_name',
    ]);
    expect(reasons(parseLocaleFolder({ 'locales/xx yy/board.json': '{}' }))).toEqual([
      'xx yy||folder_name',
    ]);
  });

  it('refuses two languages in one import', () => {
    const r = parseLocaleFolder({ 'de/board.json': '{}', 'pl/board.json': '{}' });
    expect(reasons(r)).toEqual(['*||multiple_languages']);
  });

  it('refuses the same file under two layouts', () => {
    const r = parseLocaleFolder({
      'de/board.json': j({ doctor: 'a' }),
      'locales/de/board.json': j({ doctor: 'b' }),
    });
    expect(r.errors.map((e) => e.reason)).toEqual(['duplicate_file']);
  });

  it('reports "nothing to import" and the base language', () => {
    expect(reasons(parseLocaleFolder({}))).toEqual(['*||no_files']);
    expect(reasons(parseLocaleFolder({ 'README.txt': 'x' }))).toEqual(['*||no_files']);
    expect(parseLocaleFolder({ 'uk/board.json': '{}' }).errors.map((e) => e.reason)).toEqual([
      'base_language',
    ]);
  });

  it('reports unknown files as ignored, not silently dropped', () => {
    const r = parseLocaleFolder({ ...de, 'locales/de/README.md': 'hi', '__MACOSX/x': '' });
    expect(r.errors).toEqual([]);
    expect(r.ignored.map((i) => `${i.file}|${i.reason}`)).toEqual([
      'locales/de/README.md|unknown_file',
      '__MACOSX/x|unknown_file',
    ]);
  });
});

describe('parseLocaleFolder: limits', () => {
  it('refuses too many entries, a big file and a big total', () => {
    const many = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`de/f${i}.txt`, '']));
    expect(reasons(parseLocaleFolder(many))).toEqual(['*||too_many_files']);
    const big = `{"doctor":"${'a'.repeat(LOCALE_FOLDER_LIMITS.fileBytes)}"}`;
    expect(reasons(parseLocaleFolder({ 'de/board.json': big }))).toEqual([
      'de/board.json||file_too_big',
    ]);
    const half = `{"doctor":"${'a'.repeat(60_000)}"}`;
    const files = Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`de/f${i}.json`, half]));
    expect(reasons(parseLocaleFolder(files))).toEqual(['*||total_too_big']);
  });

  it('counts bytes, not characters', () => {
    const text = `{"doctor":"${'я'.repeat(33_000)}"}`; // 66 000 bytes, 33 000 characters
    expect(reasons(parseLocaleFolder({ 'de/board.json': text }))).toEqual([
      'de/board.json||file_too_big',
    ]);
  });

  it('refuses a file with more keys than the strings PATCH allows', () => {
    const o = Object.fromEntries(Array.from({ length: 201 }, (_, i) => [`k${i}`, 'x']));
    expect(reasons(parseLocaleFolder({ 'de/board.json': j(o) }))).toEqual([
      'de/board.json||too_many_keys',
    ]);
  });

  it('refuses a huge value before any other work', () => {
    const r = parseLocaleFolder({ 'de/board.json': j({ doctor: 'x'.repeat(5000) }) });
    expect(reasons(r)).toEqual(['de/board.json|doctor|too_long']);
  });
});

describe('parseLocaleFolder: bounded output and hostile structure', () => {
  it('lists at most 100 ignored rows and counts the rest', () => {
    const many = Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`x${i}`, '1']));
    const r = parseLocaleFolder({ 'de/board.json': j({ doctor: 'A', ...many }) });
    expect(r.errors).toEqual([]);
    expect(r.ignored).toHaveLength(LOCALE_FOLDER_LIMITS.ignoredShown);
    expect(r.ignoredTotal).toBe(150);
  });

  it('language.json with thousands of keys is one error, not thousands of rows', () => {
    const big = Object.fromEntries(Array.from({ length: 6000 }, (_, i) => [`k${i}`, 1]));
    const r = parseLocaleFolder({ 'de/language.json': j(big), 'de/board.json': '{}' });
    expect(reasons(r)).toEqual(['de/language.json||too_many_keys']);
    expect(r.ignored).toEqual([]);
    const ok = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`k${i}`, 1]));
    expect(parseLocaleFolder({ 'de/language.json': j(ok) }).ignoredTotal).toBe(20);
  });

  it('accepts a Finder zip: 24 entries, the __MACOSX copies are only listed as ignored', () => {
    const files: Record<string, string> = { ...de };
    for (let i = 0; i < 20; i++) files[`__MACOSX/locales/de/._f${i}`] = '';
    const r = parseLocaleFolder(files);
    expect(Object.keys(files)).toHaveLength(23);
    expect(r.errors).toEqual([]);
    expect(r.ignoredTotal).toBe(20);
  });

  it('JSON nested 30000 deep never throws: unclosed is not_json, closed is not_object', () => {
    const depth = 30_000;
    const open = '['.repeat(depth);
    expect(reasons(parseLocaleFolder({ 'de/board.json': open }))).toEqual([
      'de/board.json||not_json',
    ]);
    const closed = `${open}${']'.repeat(depth)}`;
    expect(reasons(parseLocaleFolder({ 'de/board.json': closed }))).toEqual([
      'de/board.json||not_object',
    ]);
    const nestedObject = `{"doctor":${open}${']'.repeat(depth)}}`;
    expect(reasons(parseLocaleFolder({ 'de/board.json': nestedObject }))).toEqual([
      'de/board.json|doctor|not_string',
    ]);
  });
});

describe('parseLocaleFolder: content errors', () => {
  it('names file, key and reason for every class', () => {
    const r = parseLocaleFolder({
      'de/board.json': j({
        doctor: 'a\u202eb', // bidi override
        name: 42,
        cab: 'x'.repeat(501),
        day1: 'Montag lang!', // 12 chars is fine; 13 below
        day2: 'Montagmorgens',
        page: 'Seite {x}',
        floorTitle: 'Etage',
        locale: 'not a locale',
        loading: 'wrong file',
        bogus: 'x',
      }),
    });
    expect(reasons(r).sort()).toEqual(
      [
        'de/board.json|cab|too_long',
        'de/board.json|day2|too_long',
        'de/board.json|doctor|unsafe',
        'de/board.json|floorTitle|placeholders',
        'de/board.json|loading|wrong_file',
        'de/board.json|locale|locale',
        'de/board.json|name|not_string',
        'de/board.json|page|placeholders',
      ].sort(),
    );
    expect(r.ignored).toEqual([{ file: 'de/board.json', key: 'bogus', reason: 'unknown_key' }]);
  });

  it('reports not JSON, not an object, bad language.json', () => {
    const r = parseLocaleFolder({
      'de/board.json': '{oops',
      'de/system.json': '[1]',
      'de/alert.json': 'null',
      'de/language.json': j({ code: 'pl', name: '', extra: 1 }),
    });
    expect(reasons(r).sort()).toEqual(
      [
        'de/alert.json||not_object',
        'de/board.json||not_json',
        'de/language.json|code|code_mismatch',
        'de/language.json|name|bad_name',
        'de/system.json||not_object',
      ].sort(),
    );
    expect(r.ignored).toEqual([{ file: 'de/language.json', key: 'extra', reason: 'unknown_key' }]);
  });

  it('a non-string file body is not JSON', () => {
    const r = parseLocaleFolder({ 'de/board.json': 5 as unknown as string });
    expect(reasons(r)).toEqual(['de/board.json||not_json']);
  });
});

describe('parseLocaleFolder: hostile keys', () => {
  it('__proto__, constructor and prototype keys are ignored and cannot reach the result', () => {
    const text =
      '{"__proto__":{"polluted":"yes"},"constructor":"x","prototype":"y","doctor":"Arzt"}';
    const r = parseLocaleFolder({ 'de/board.json': text });
    expect(r.errors).toEqual([]);
    expect(r.strings).toEqual({ doctor: 'Arzt' });
    expect(Object.getPrototypeOf(r.strings)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(r.ignored.map((i) => i.key).sort()).toEqual(['__proto__', 'constructor', 'prototype']);
  });

  it('a hostile key is echoed as "?" and a __proto__ folder is refused', () => {
    const r = parseLocaleFolder({ 'de/board.json': j({ ['<img onerror=1>']: 'x' }) });
    expect(r.ignored[0]).toEqual({ file: 'de/board.json', key: '?', reason: 'unknown_key' });
    const p = parseLocaleFolder({ '__proto__/board.json': '{}' });
    expect(p.errors.map((e) => e.reason)).toEqual(['folder_name']);
    expect(({} as Record<string, unknown>).board).toBeUndefined();
  });

  it('rejects control characters and NFC-different lookalikes are normalised by the plan', () => {
    const r = parseLocaleFolder({ 'de/board.json': j({ doctor: 'a\u0000b', cab: 'x\ny' }) });
    expect(reasons(r).sort()).toEqual(['de/board.json|cab|unsafe', 'de/board.json|doctor|unsafe']);
    const decomposed = parseLocaleFolder({
      'de/board.json': j({ doctor: 'Ärzte'.normalize('NFD') }),
    });
    const plan = planLocaleImport('de', {}, decomposed.strings, 'merge');
    expect(plan.next.doctor).toBe('Ärzte'.normalize('NFC'));
  });
});

describe('planLocaleImport', () => {
  const strings = { doctor: 'Arzt', cab: 'Raum' };

  it('merge: counts added, changed, unchanged; other keys stay', () => {
    const stored = { doctor: 'Doktor', name: 'Name', cab: 'Raum' };
    const p = planLocaleImport('de', stored, strings, 'merge');
    expect(p).toMatchObject({ added: 0, changed: 1, unchanged: 1, cleared: 0 });
    expect(p.next).toEqual({ doctor: 'Arzt', name: 'Name', cab: 'Raum' });
    const n = planLocaleImport('de', {}, strings, 'merge');
    expect(n).toMatchObject({ added: 2, changed: 0, unchanged: 0, cleared: 0 });
  });

  it('replace: keys missing from the files lose their override', () => {
    const stored = { doctor: 'Doktor', name: 'Name' };
    const p = planLocaleImport('de', stored, strings, 'replace');
    expect(p).toMatchObject({ added: 1, changed: 1, unchanged: 0, cleared: 1 });
    expect(p.next).toEqual({ doctor: 'Arzt', cab: 'Raum' });
  });

  it('blank means not translated: no-op on nothing, removal over an override', () => {
    expect(planLocaleImport('de', {}, { doctor: '' }, 'merge')).toMatchObject({
      added: 0,
      changed: 0,
      unchanged: 1,
    });
    const p = planLocaleImport('de', { doctor: 'Arzt' }, { doctor: ' ' }, 'merge');
    expect(p.next).toEqual({});
    expect(p.changed).toBe(1);
  });

  it('any bad key stops everything and counts nothing', () => {
    const p = planLocaleImport('de', { doctor: 'A' }, { doctor: 'B', page: 'x' }, 'merge');
    expect(p.errors).toEqual([{ key: 'page', reason: 'placeholders' }]);
    expect(p.next).toEqual({ doctor: 'A' });
    expect(p).toMatchObject({ added: 0, changed: 0, unchanged: 0, cleared: 0 });
  });

  it('into a built-in language only differences from the defaults are kept', () => {
    const p = planLocaleImport(
      'en',
      {},
      { doctor: BUILTIN_STRINGS.en.doctor, cab: 'Office' },
      'merge',
    );
    expect(p.next).toEqual({ cab: 'Office' });
    expect(p).toMatchObject({ added: 1, unchanged: 1 });
  });
});

describe('buildLocaleFiles', () => {
  it('writes three group files and language.json under locales/<code>/', () => {
    const files = buildLocaleFiles('de', 'Deutsch', { doctor: 'Arzt', bogus: 'x' });
    expect(Object.keys(files).sort()).toEqual([
      'locales/de/alert.json',
      'locales/de/board.json',
      'locales/de/language.json',
      'locales/de/system.json',
    ]);
    const board = JSON.parse(files['locales/de/board.json']!) as Record<string, string>;
    expect(Object.keys(board)).toEqual([...STRING_GROUPS.board]);
    expect(board.doctor).toBe('Arzt');
    expect(board.cab).toBe(''); // untranslated: a template, not Ukrainian text
    expect(JSON.parse(files['locales/de/language.json']!)).toEqual({ code: 'de', name: 'Deutsch' });
  });

  it('a built-in language is exported complete: defaults plus overrides', () => {
    const files = buildLocaleFiles('en', 'English', { cab: 'Office' });
    const g = (name: StringGroup) =>
      JSON.parse(files[`locales/en/${name}.json`]!) as Record<string, string>;
    expect(g('board').cab).toBe('Office');
    expect(g('board').doctor).toBe(BUILTIN_STRINGS.en.doctor);
    expect(Object.values(g('alert')).every((v) => v !== '')).toBe(true);
  });

  it('round trip: export -> parse -> plan against the same data changes nothing', () => {
    for (const [code, own] of [
      ['de', { doctor: 'Arzt', page: 'Seite {p} von {n}', day1: 'Mo' }],
      ['en', { cab: 'Office' }],
      ['pl', {}],
    ] as const) {
      const parsed = parseLocaleFolder(buildLocaleFiles(code, 'X', own));
      expect(parsed.errors).toEqual([]);
      expect(parsed.code).toBe(code);
      for (const mode of ['merge', 'replace'] as const) {
        const p = planLocaleImport(code, own, parsed.strings, mode);
        expect(p.errors).toEqual([]);
        expect(p.added + p.changed + p.cleared).toBe(0);
        expect(p.next).toEqual(own);
      }
    }
  });
});

describe('localeImportRequestSchema', () => {
  it('is strict, defaults to merge and limits entries', () => {
    expect(localeImportRequestSchema.parse({ files: {} }).mode).toBe('merge');
    expect(localeImportRequestSchema.safeParse({ files: {}, extra: 1 }).success).toBe(false);
    expect(localeImportRequestSchema.safeParse({ files: {}, mode: 'wipe' }).success).toBe(false);
    const many = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`a${i}`, '']));
    expect(localeImportRequestSchema.safeParse({ files: many }).success).toBe(false);
  });
});
