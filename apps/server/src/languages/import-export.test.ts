import {
  BUILTIN_STRINGS,
  MAX_PLAYER_LANGUAGES,
  STRING_KEYS,
  buildLocaleFiles,
  type LocaleImportCommit,
  type LocaleImportPreview,
} from '@medtablo/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { makeKit, type Kit } from '../screens/test-kit.js';
import { audit, lang, wipe } from './test-helpers.js';

let k: Kit;
beforeAll(async () => {
  k = await makeKit({
    prefix: 'langio',
    app: {
      languages: {
        importRateLimit: { max: 1000, windowMs: 60_000 },
        previewRateLimit: { max: 1000, windowMs: 60_000 },
      },
    },
  });
}, 600_000);
beforeEach(async () => {
  await wipe(k);
  await k.reset();
});
afterAll(async () => {
  await wipe(k);
  await k.close();
});

const PREVIEW = '/api/languages/import/preview';
const COMMIT = '/api/languages/import/commit';
const j = (o: unknown) => JSON.stringify(o);
const de = (extra: Record<string, string> = {}) => ({
  'locales/de/board.json': j({ doctor: 'Arzt', cab: 'Raum', day1: 'Mo' }),
  'locales/de/language.json': j({ code: 'de', name: 'Deutsch' }),
  ...extra,
});
const preview = (who: string | undefined, body: unknown) => k.call('POST', PREVIEW, who, body);
const commit = (who: string | undefined, body: unknown) => k.call('POST', COMMIT, who, body);
const stored = async (code: string, org = k.ids.org) =>
  (await k.db.language.findFirst({ where: { organizationId: org, code } })) as {
    strings: unknown;
    name: string;
    builtin: boolean;
  } | null;
const seedBuiltins = async () => {
  await lang(k, 'uk', { name: 'Українська' });
  await lang(k, 'en', { name: 'English' });
};

describe('GET /api/languages/:code/export', () => {
  it('every role reads, uncached; anonymous gets 401', async () => {
    await seedBuiltins();
    await lang(k, 'de', { name: 'Deutsch', strings: { doctor: 'Arzt' } });
    expect((await k.call('GET', '/api/languages/de/export')).statusCode).toBe(401);
    for (const who of ['admin', 'editor', 'viewer']) {
      const r = await k.call('GET', '/api/languages/de/export', who);
      expect(r.statusCode).toBe(200);
      expect(r.headers['cache-control']).toBe('no-store');
    }
    const body = (await k.call('GET', '/api/languages/de/export', 'viewer')).json() as {
      code: string;
      name: string;
      files: Record<string, string>;
    };
    expect(body).toMatchObject({ code: 'de', name: 'Deutsch' });
    expect(Object.keys(body.files).sort()).toEqual([
      'locales/de/alert.json',
      'locales/de/board.json',
      'locales/de/language.json',
      'locales/de/system.json',
    ]);
    expect(JSON.parse(body.files['locales/de/board.json']!).doctor).toBe('Arzt');
  });

  it('exports the built-ins complete, uk without a stored row, 404 for unknown and foreign codes', async () => {
    await lang(k, 'en', { name: 'English', strings: { cab: 'Office' } });
    const en = (await k.call('GET', '/api/languages/en/export', 'viewer')).json() as {
      files: Record<string, string>;
    };
    const board = JSON.parse(en.files['locales/en/board.json']!) as Record<string, string>;
    expect(board.cab).toBe('Office');
    expect(board.doctor).toBe(BUILTIN_STRINGS.en.doctor);
    expect((await k.call('GET', '/api/languages/uk/export', 'viewer')).statusCode).toBe(200);
    expect((await k.call('GET', '/api/languages/xx/export', 'viewer')).statusCode).toBe(404);
    await lang(k, 'pl', { name: 'Polski' }, k.ids.other);
    expect((await k.call('GET', '/api/languages/pl/export', 'admin')).statusCode).toBe(404);
    expect((await k.call('GET', '/api/languages/..%2Fx/export', 'admin')).statusCode).toBe(400);
  });
});

describe('import roles and shape', () => {
  it('admin only; editor/viewer 403, anonymous 401, before the body is parsed', async () => {
    for (const url of [PREVIEW, COMMIT]) {
      expect((await k.call('POST', url, 'editor', { files: de() })).statusCode).toBe(403);
      expect((await k.call('POST', url, 'viewer', { files: de() })).statusCode).toBe(403);
      expect((await k.call('POST', url, undefined, { files: de() })).statusCode).toBe(401);
    }
    expect(await stored('de')).toBeNull();
  });

  it('strict zod: unknown fields, bad mode, non-string files, too many files are 400', async () => {
    for (const bad of [
      {},
      { files: de(), extra: 1 },
      { files: de(), mode: 'wipe' },
      { files: { 'a/b.json': 5 } },
      { files: Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`a${i}`, ''])) },
      { files: de(), name: '‮evil' },
    ]) {
      expect((await preview('admin', bad)).statusCode).toBe(400);
      expect((await commit('admin', bad)).statusCode).toBe(400);
    }
  });

  it('413 above the explicit body limit, also on commit', async () => {
    const big = { files: { 'de/board.json': 'x'.repeat(700 * 1024) } };
    expect((await preview('admin', big)).statusCode).toBe(413);
    expect((await commit('admin', big)).statusCode).toBe(413);
  });

  it('is rate limited per user: previews 3, commits 2 here (production 30 and 10 per minute), separately', async () => {
    const small = await makeKit({
      prefix: 'langio2',
      app: {
        languages: {
          importRateLimit: { max: 2, windowMs: 60_000 },
          previewRateLimit: { max: 3, windowMs: 60_000 },
        },
      },
    });
    try {
      const prev: number[] = [];
      for (let i = 0; i < 5; i++) {
        prev.push((await small.call('POST', PREVIEW, 'admin', { files: de() })).statusCode);
      }
      expect(prev).toEqual([200, 200, 200, 429, 429]);
      // previews used up the preview window only: commits still have their own
      const com: number[] = [];
      for (let i = 0; i < 3; i++) {
        com.push((await small.call('POST', COMMIT, 'admin', { files: de() })).statusCode);
      }
      expect(com).toEqual([200, 200, 429]);
      expect((await small.call('POST', PREVIEW, 'admin2', { files: de() })).statusCode).toBe(200);
      // the limiter runs after the guard: refused callers neither consume nor see a 429
      for (let i = 0; i < 5; i++) {
        expect((await small.call('POST', PREVIEW, 'viewer', { files: de() })).statusCode).toBe(403);
        expect((await small.call('POST', PREVIEW, undefined, { files: de() })).statusCode).toBe(
          401,
        );
      }
    } finally {
      await wipe(small);
      await small.close();
    }
  });
});

describe('preview', () => {
  it('counts without writing; creating needs no name when language.json has one', async () => {
    const r = await preview('admin', { files: de() });
    expect(r.statusCode).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.json()).toMatchObject({
      code: 'de',
      name: 'Deutsch',
      exists: false,
      builtin: false,
      mode: 'merge',
      added: 3,
      changed: 0,
      unchanged: 0,
      cleared: 0,
      needsName: false,
      errors: [],
    });
    expect(await stored('de')).toBeNull();
    expect(await audit(k, 'language-import')).toHaveLength(0);
  });

  it('asks for a name when there is none, and accepts it from the body', async () => {
    const files = { 'de/board.json': j({ doctor: 'Arzt' }) };
    const p = (await preview('admin', { files })).json() as LocaleImportPreview;
    expect(p.needsName).toBe(true);
    expect(p.errors.map((e) => e.reason)).toContain('no_name');
    const q = (await preview('admin', { files, name: 'Deutsch' })).json() as LocaleImportPreview;
    expect(q).toMatchObject({ needsName: false, errors: [], added: 1 });
  });

  it('merge vs replace for an existing language', async () => {
    await lang(k, 'de', { name: 'Deutsch', strings: { doctor: 'Doktor', name: 'Name' } });
    const files = de();
    const m = (await preview('admin', { files })).json() as LocaleImportPreview;
    expect(m).toMatchObject({ exists: true, added: 2, changed: 1, unchanged: 0, cleared: 0 });
    const r = (await preview('admin', { files, mode: 'replace' })).json() as LocaleImportPreview;
    expect(r).toMatchObject({ added: 2, changed: 1, cleared: 1 });
    expect((await stored('de'))!.strings).toEqual({ doctor: 'Doktor', name: 'Name' });
  });

  it('lists errors with file, key and reason, and warnings for unknown keys/files', async () => {
    const files = {
      ...de(),
      'locales/de/system.json': j({ pairStep: 'ok', loading: 'a‮b', bogus: '1' }),
      'locales/de/README.md': 'x',
    };
    const p = (await preview('admin', { files })).json() as LocaleImportPreview;
    expect(p.errors).toEqual([
      { file: 'locales/de/system.json', key: 'loading', reason: 'unsafe' },
    ]);
    expect(p.ignored).toEqual(
      expect.arrayContaining([
        { file: 'locales/de/system.json', key: 'bogus', reason: 'unknown_key' },
        { file: 'locales/de/README.md', reason: 'unknown_file' },
      ]),
    );
    expect(p).toMatchObject({ added: 0, changed: 0 });
  });

  it('keeps the name of an existing language and says so', async () => {
    await lang(k, 'de', { name: 'Germanisch' });
    const p = (await preview('admin', { files: de() })).json() as LocaleImportPreview;
    expect(p.name).toBe('Germanisch');
    expect(p.ignored).toContainEqual({ file: 'language.json', key: 'name', reason: 'name_kept' });
  });

  it('refuses at the language limit', async () => {
    for (let i = 0; i < MAX_PLAYER_LANGUAGES; i++) {
      await lang(k, `x${String.fromCharCode(97 + (i % 26))}${i >= 26 ? 'z' : ''}`);
    }
    const p = (await preview('admin', { files: de() })).json() as LocaleImportPreview;
    expect(p.errors).toContainEqual({ file: '*', reason: 'language_limit' });
  });
});

describe('commit', () => {
  it('creates the language with the strings, joins no rotation, journals counters only', async () => {
    const r = await commit('admin', { files: de() });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({
      code: 'de',
      created: true,
      added: 3,
      changed: 0,
      unchanged: 0,
      cleared: 0,
    });
    const row = await stored('de');
    expect(row).toMatchObject({ name: 'Deutsch', builtin: false });
    expect(row!.strings).toEqual({ doctor: 'Arzt', cab: 'Raum', day1: 'Mo' });
    expect(await k.db.settings.findUnique({ where: { organizationId: k.ids.org } })).toBeNull();
    const a = await audit(k, 'language-import');
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ entityId: 'de' });
    const text = JSON.stringify(a[0]!.details);
    expect(text).not.toMatch(/Arzt|Raum|Deutsch/);
    expect(a[0]!.details).toMatchObject({
      mode: 'merge',
      created: true,
      added: 3,
      changed: 0,
      cleared: 0,
    });
  });

  it('merge keeps other keys, replace drops them', async () => {
    await lang(k, 'de', { name: 'Deutsch', strings: { doctor: 'Doktor', name: 'Name' } });
    await commit('admin', { files: de() });
    expect((await stored('de'))!.strings).toEqual({
      doctor: 'Arzt',
      name: 'Name',
      cab: 'Raum',
      day1: 'Mo',
    });
    const r = (
      await commit('admin', { files: de(), mode: 'replace' })
    ).json() as LocaleImportCommit;
    expect(r).toMatchObject({ created: false, added: 0, changed: 0, unchanged: 3, cleared: 1 });
    expect((await stored('de'))!.strings).toEqual({ doctor: 'Arzt', cab: 'Raum', day1: 'Mo' });
  });

  it('a repeat is a no-op: no write, no audit row', async () => {
    await commit('admin', { files: de() });
    const before = (await k.db.language.findFirst({
      where: { code: 'de', organizationId: k.ids.org },
    }))!;
    const r = (await commit('admin', { files: de() })).json() as LocaleImportCommit;
    expect(r).toMatchObject({ created: false, added: 0, changed: 0, unchanged: 3 });
    const after = (await k.db.language.findFirst({
      where: { code: 'de', organizationId: k.ids.org },
    }))!;
    expect(after.updatedAt).toEqual(before.updatedAt);
    expect(await audit(k, 'language-import')).toHaveLength(1);
  });

  it('re-validates: a bad file is 400 invalid_import and nothing is written', async () => {
    const bad = de({ 'locales/de/alert.json': j({ lNone: 'ok', go: 'x'.repeat(501) }) });
    const r = await commit('admin', { files: bad });
    expect(r.statusCode).toBe(400);
    expect(r.json().error.code).toBe('invalid_import');
    expect(r.json().error.details).toEqual([
      { file: 'locales/de/alert.json', key: 'go', reason: 'too_long' },
    ]);
    expect(await stored('de')).toBeNull();
    const noName = await commit('admin', { files: { 'de/board.json': j({ doctor: 'A' }) } });
    expect(noName.statusCode).toBe(400);
    expect(await stored('de')).toBeNull();
  });

  it('a name from the dialog creates the language', async () => {
    const r = await commit('admin', {
      files: { 'pl/board.json': j({ doctor: 'Lekarz' }) },
      name: 'Polski',
    });
    expect(r.statusCode).toBe(200);
    expect(await stored('pl')).toMatchObject({ name: 'Polski' });
  });

  it('409 language_limit when the organization is full', async () => {
    for (let i = 0; i < MAX_PLAYER_LANGUAGES; i++) {
      await lang(k, `x${String.fromCharCode(97 + (i % 26))}${i >= 26 ? 'z' : ''}`);
    }
    const r = await commit('admin', { files: de() });
    expect(r.statusCode).toBe(409);
    expect(r.json().error.code).toBe('language_limit');
  });

  it('two parallel creations of one code do not make two rows', async () => {
    const [a, b] = await Promise.all([
      commit('admin', { files: de() }),
      commit('admin2', { files: de() }),
    ]);
    expect([a.statusCode, b.statusCode].filter((s) => s === 200).length).toBeGreaterThanOrEqual(1);
    expect(a.statusCode === 409 || a.statusCode === 200).toBe(true);
    expect(await k.db.language.count({ where: { organizationId: k.ids.org, code: 'de' } })).toBe(1);
  });

  it('tenant isolation: importing into A never touches B, B cannot see A', async () => {
    await lang(k, 'de', { name: 'Deutsch B', strings: { doctor: 'Keep' } }, k.ids.other);
    await commit('admin', { files: de() });
    expect((await stored('de', k.ids.other))!.strings).toEqual({ doctor: 'Keep' });
    expect((await stored('de'))!.strings).toMatchObject({ doctor: 'Arzt' });
    const p = (
      await k.call('POST', PREVIEW, 'other', { files: de() })
    ).json() as LocaleImportPreview;
    expect(p).toMatchObject({ exists: true, changed: 1, added: 2 });
  });
});

describe('commit bound to the preview (expect)', () => {
  const counts = (r: LocaleImportPreview) => ({
    added: r.added,
    changed: r.changed,
    cleared: r.cleared,
  });
  it('commits when the counts still match', async () => {
    await lang(k, 'de', { name: 'Deutsch', strings: { doctor: 'Doktor', name: 'Name' } });
    const p = (
      await preview('admin', { files: de(), mode: 'replace' })
    ).json() as LocaleImportPreview;
    const r = await commit('admin', { files: de(), mode: 'replace', expect: counts(p) });
    expect(r.statusCode).toBe(200);
    expect((await stored('de'))!.strings).toEqual({ doctor: 'Arzt', cab: 'Raum', day1: 'Mo' });
  });

  it('409 import_changed after a write between preview and commit; nothing is written', async () => {
    await lang(k, 'de', { name: 'Deutsch', strings: { doctor: 'Doktor', name: 'Name' } });
    const p = (
      await preview('admin', { files: de(), mode: 'replace' })
    ).json() as LocaleImportPreview;
    expect(p.cleared).toBe(1);
    // someone else adds one more key meanwhile: replace would now clear two
    await k.db.language.updateMany({
      where: { organizationId: k.ids.org, code: 'de' },
      data: { strings: { doctor: 'Doktor', name: 'Name', empty: undefined, loading: 'Laden' } },
    });
    const before = await stored('de');
    const r = await commit('admin', { files: de(), mode: 'replace', expect: counts(p) });
    expect(r.statusCode).toBe(409);
    expect(r.json().error.code).toBe('import_changed');
    expect(await stored('de')).toEqual(before);
    expect(await audit(k, 'language-import')).toHaveLength(0);
    // a fresh preview matches again
    const p2 = (
      await preview('admin', { files: de(), mode: 'replace' })
    ).json() as LocaleImportPreview;
    expect(
      (await commit('admin', { files: de(), mode: 'replace', expect: counts(p2) })).statusCode,
    ).toBe(200);
  });

  it('a creation preview is refused when the language appeared meanwhile', async () => {
    const p = (await preview('admin', { files: de() })).json() as LocaleImportPreview;
    await lang(k, 'de', { name: 'Deutsch', strings: { doctor: 'Arzt' } });
    const r = await commit('admin', { files: de(), expect: counts(p) });
    expect(r.statusCode).toBe(409);
  });

  it('expect is strict: unknown fields and negative numbers are 400', async () => {
    for (const bad of [
      { added: 1, changed: 0, cleared: 0, extra: 1 },
      { added: -1, changed: 0, cleared: 0 },
    ]) {
      expect((await commit('admin', { files: de(), expect: bad })).statusCode).toBe(400);
    }
  });
});

describe('bounded answers', () => {
  it('caps the ignored list and keeps the total; language.json with many keys is refused', async () => {
    const many = Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`x${i}`, '1']));
    const p = (
      await preview('admin', {
        files: {
          'de/board.json': j({ doctor: 'A', ...many }),
          'de/language.json': j({ name: 'D' }),
        },
      })
    ).json() as LocaleImportPreview;
    expect(p.errors).toEqual([]);
    expect(p.ignored).toHaveLength(100);
    expect(p.ignoredTotal).toBe(150);
    const bigLang = Object.fromEntries(Array.from({ length: 6000 }, (_, i) => [`k${i}`, 1]));
    const q = (
      await preview('admin', {
        files: { 'de/board.json': j({ doctor: 'A' }), 'de/language.json': j(bigLang) },
      })
    ).json() as LocaleImportPreview;
    expect(q.errors).toContainEqual({ file: 'de/language.json', reason: 'too_many_keys' });
    expect(JSON.stringify(q).length).toBeLessThan(2000);
  });
});

describe('built-in languages', () => {
  it('uk cannot be imported into (preview and commit say so)', async () => {
    await seedBuiltins();
    const files = { 'locales/uk/board.json': j({ doctor: 'Лікар' }) };
    const p = (await preview('admin', { files })).json() as LocaleImportPreview;
    expect(p.errors.map((e) => e.reason)).toContain('base_language');
    const c = await commit('admin', { files });
    expect(c.statusCode).toBe(400);
    expect((await stored('uk'))!.strings).toEqual({});
  });

  it('importing into en stores only differences from the defaults', async () => {
    await seedBuiltins();
    const files = {
      'locales/en/board.json': j({ doctor: BUILTIN_STRINGS.en.doctor, cab: 'Office' }),
    };
    const r = (await commit('admin', { files })).json() as LocaleImportCommit;
    expect(r).toMatchObject({ created: false, added: 1, unchanged: 1 });
    expect((await stored('en'))!.strings).toEqual({ cab: 'Office' });
    expect((await stored('en'))!).toMatchObject({ builtin: true, name: 'English' });
  });

  it('regression for the USER_GUIDE promise "a language can be returned to files by importing the folder": en folder in replace mode clears every override', async () => {
    await seedBuiltins();
    await commit('admin', {
      files: { 'locales/en/board.json': j({ cab: 'Office', doctor: 'Specialty' }) },
    });
    expect((await stored('en'))!.strings).toEqual({ cab: 'Office', doctor: 'Specialty' });
    const files = buildLocaleFiles('en', 'English', {});
    const r = (await commit('admin', { files, mode: 'replace' })).json() as LocaleImportCommit;
    expect(r).toMatchObject({ added: 0 });
    expect((await stored('en'))!.strings).toEqual({});
  });

  it('a missing en row is created as a built-in named English', async () => {
    const files = { 'en/board.json': j({ cab: 'Office' }) };
    expect((await commit('admin', { files })).statusCode).toBe(200);
    expect(await stored('en')).toMatchObject({ builtin: true, name: 'English' });
  });

  it('a folder copied from the repo en files imports as no overrides', async () => {
    await seedBuiltins();
    const files = buildLocaleFiles('en', 'English', {});
    const r = (await commit('admin', { files })).json() as LocaleImportCommit;
    expect(r).toMatchObject({ added: 0, changed: 0, cleared: 0, unchanged: STRING_KEYS.length });
    expect((await stored('en'))!.strings).toEqual({});
  });
});

describe('round trip', () => {
  it('export -> import changes nothing (custom and built-in), in both modes', async () => {
    await seedBuiltins();
    await lang(k, 'de', {
      name: 'Deutsch',
      strings: { doctor: 'Arzt', page: 'Seite {p} von {n}', day1: 'Mo' },
    });
    await k.db.language.updateMany({
      where: { organizationId: k.ids.org, code: 'en' },
      data: { strings: { cab: 'Office' } },
    });
    for (const code of ['de', 'en']) {
      const exp = (await k.call('GET', `/api/languages/${code}/export`, 'viewer')).json() as {
        files: Record<string, string>;
      };
      for (const mode of ['merge', 'replace']) {
        const r = (await commit('admin', { files: exp.files, mode })).json() as LocaleImportCommit;
        expect(r).toMatchObject({ created: false, added: 0, changed: 0, cleared: 0 });
      }
    }
    expect(await audit(k, 'language-import')).toHaveLength(0);
  });
});

describe('hostile content', () => {
  const bad: [string, Record<string, string>][] = [
    [
      'prototype keys',
      { 'de/board.json': '{"__proto__":{"x":"1"},"constructor":"y","doctor":"A"}' },
    ],
    ['bidi override', { 'de/board.json': j({ doctor: 'a‮b' }) }],
    ['control chars', { 'de/board.json': j({ doctor: 'a\u0000b' }) }],
    ['wrong placeholders', { 'de/board.json': j({ page: 'Seite {x}' }) }],
    ['huge value', { 'de/board.json': j({ doctor: 'x'.repeat(100_000) }) }],
    ['traversal', { '../de/board.json': j({ doctor: 'A' }) }],
    ['not json', { 'de/board.json': 'not json' }],
    ['array', { 'de/board.json': '[]' }],
  ];
  it.each(bad)('%s: never reaches the database', async (_n, files) => {
    const name = 'Deutsch';
    const c = await commit('admin', { files, name });
    if (_n === 'prototype keys') {
      expect(c.statusCode).toBe(200);
      expect((await stored('de'))!.strings).toEqual({ doctor: 'A' });
      expect(({} as Record<string, unknown>).x).toBeUndefined();
    } else {
      expect([400, 413]).toContain(c.statusCode);
      expect(await stored('de')).toBeNull();
    }
  });
});
