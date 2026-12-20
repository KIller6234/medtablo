import { BUILTIN_STRINGS, parseLocaleFolder, placeholdersOf } from '@medtablo/shared';
import { describe, expect, it } from 'vitest';
import { findHardcoded } from '../scripts/check-ui-strings.js';
import { buildPack, flatten } from '../scripts/translation-pack.js';

const empty = () => undefined;
const read = (pack: Record<string, string>, path: string) =>
  JSON.parse(pack[path]!) as Record<string, string>;

describe('translation pack', () => {
  const { files } = buildPack(empty);

  it('flattens nested dictionaries to dotted keys and refuses non-strings', () => {
    expect(flatten({ a: { b: 'x' }, c: 'y' })).toEqual({ 'a.b': 'x', c: 'y' });
    expect(() => flatten({ a: { b: 1 } })).toThrow('a.b');
  });

  it('holds every board string, alert texts verbatim', () => {
    const merged = Object.assign(
      {},
      ...['board', 'system', 'alert'].map((g) => read(files, `locales/board/en/${g}.json`)),
    ) as Record<string, string>;
    expect(merged).toEqual(BUILTIN_STRINGS.en);
    expect(read(files, 'locales/board/uk/alert.json').go).toBe(BUILTIN_STRINGS.uk.go);
  });

  it('has a board folder the cabinet import accepts', () => {
    const folder = Object.fromEntries(
      ['board', 'system', 'alert'].map((g) => [
        `en/${g}.json`,
        files[`locales/board/en/${g}.json`]!,
      ]),
    );
    const parsed = parseLocaleFolder(folder);
    expect(parsed.errors).toEqual([]);
    expect(parsed.ignored).toEqual([]);
  });

  it.each(['cabinet', 'superadmin'])('%s: en has the uk keys, all left to translate', (app) => {
    const uk = read(files, `locales/${app}/uk.json`);
    const en = read(files, `locales/${app}/en.json`);
    expect(Object.keys(en)).toEqual(Object.keys(uk));
    expect(Object.values(en).every((v) => v === '')).toBe(true);
    expect(Object.values(uk).every((v) => v !== '')).toBe(true);
  });

  it('includes the team section of the superadmin', () => {
    expect(read(files, 'locales/superadmin/uk.json')['team.linkSent']).toBeTruthy();
    expect(placeholdersOf(read(files, 'locales/superadmin/uk.json')['team.actionFor']!)).toEqual([
      'action',
      'email',
    ]);
  });

  it('includes the dictionaries that live outside i18n/', () => {
    expect(read(files, 'locales/cabinet/uk.json')['languagesTab.list.title']).toBeTruthy();
    expect(Object.keys(read(files, 'locales/superadmin/uk.json'))).toContainEqual(
      expect.stringMatching(/^branding\./),
    );
  });

  it('keeps delivered translations on regeneration and reports outdated ones', () => {
    const previous: Record<string, string> = {
      'locales/cabinet/uk.json': JSON.stringify({ 'app.title': 'МедТабло', 'app.loading': 'Old' }),
      'locales/cabinet/en.json': JSON.stringify({
        'app.title': 'MedTablo',
        'app.loading': 'Loading…',
        'gone.key': 'x',
      }),
    };
    const again = buildPack((p) => previous[p]);
    const en = read(again.files, 'locales/cabinet/en.json');
    expect(en['app.title']).toBe('MedTablo');
    expect(en['app.loading']).toBe('Loading…');
    expect(en).not.toHaveProperty('gone.key');
    expect(again.outdated).toEqual(['cabinet: app.loading']);
    expect(again.dropped).toEqual(['cabinet: gone.key']);
  });
});

describe('hard-coded string check', () => {
  const texts = (source: string) => findHardcoded('x.tsx', source).map((f) => f.text);

  it('finds Cyrillic literals, templates and JSX text', () => {
    expect(texts("const a = 'Привіт';")).toEqual(['Привіт']);
    expect(texts('const a = `Всього ${n}`;')).toEqual(['Всього']);
    expect(texts('const a = <p>Увага</p>;')).toEqual(['Увага']);
  });

  it('finds Latin text shown to the user', () => {
    expect(texts('const a = <p>Save changes</p>;')).toEqual(['Save changes']);
    expect(texts("const a = <p>{'Save'}</p>;")).toEqual(['Save']);
    expect(texts('const a = <img alt="Logo" />;')).toEqual(['Logo']);
    expect(texts("const a = <input placeholder={x ? 'Name' : t('a')} />;")).toEqual(['Name']);
  });

  it('ignores comments, regexps, identifiers and keys', () => {
    expect(
      texts(`// Коментар
        /* ще */ const re = /[а-я]/;
        const a = <p className="title" role="alert" aria-label={t('app.title')}>{t('a.b')} · 12</p>;
        const m = mode === 'edit' ? 'x' : 'y';`),
    ).toEqual([]);
  });

  it('reports the line', () => {
    expect(findHardcoded('x.ts', "\n\nconst a = 'Ні';")[0]!.line).toBe(3);
  });
});
