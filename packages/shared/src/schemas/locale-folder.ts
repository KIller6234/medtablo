import { z } from 'zod';
import { FALLBACK_LANG, cleanStrings, isStringKey, resolveStrings } from '../i18n/catalog.js';
import {
  STRING_GROUPS,
  STRING_GROUP_NAMES,
  STRING_KEYS,
  type PartialStrings,
  type StringGroup,
} from '../i18n/keys.js';
import { MAX_LANGUAGE_STRING, MAX_LANGUAGE_STRINGS } from '../i18n/limits.js';
import {
  languageCodeSchema,
  languageNameSchema,
  planStringsPatch,
  type StringProblem,
} from './language.js';

/**
 * The folder format of a language (ADR 0011 decision 3, task 4.3c): `locales/<code>/{board,system,
 * alert}.json` (interface strings, same grouping as `packages/shared/locales/<code>/`) plus an
 * optional `language.json` `{code, name}`. This module is pure: it turns a map `path -> JSON text`
 * into a typed import plan (client and server run the same code; the server never trusts the
 * client) and builds that map for export. No zip, no disk, no Fastify here.
 */
export const LOCALE_FOLDER_LIMITS = {
  /**
   * Archive entries. 4 files are expected; 24 leaves room for the folder entries and the
   * `__MACOSX/._*` copies a Finder zip adds (16 entries for one language). Bytes stay capped.
   */
  files: 24,
  /** Keys accepted in `language.json` (code, name and a little slack). */
  languageKeys: 20,
  /** Rows of the `ignored` list that are listed; the rest is only counted. */
  ignoredShown: 100,
  /** One file, UTF-8 bytes (and one inflated zip entry). */
  fileBytes: 64 * 1024,
  /** All files together, UTF-8 bytes. */
  totalBytes: 256 * 1024,
  /** Zip guard: an entry above `ratioFromBytes` may not inflate more than `ratio` times. */
  ratio: 100,
  ratioFromBytes: 8 * 1024,
  /** Longest accepted path. */
  pathLength: 200,
} as const;

export const FOLDER_GROUP_FILES = STRING_GROUP_NAMES;
export const LANGUAGE_FILE = 'language';

export type FolderReason =
  | StringProblem
  | 'too_many_files'
  | 'file_too_big'
  | 'total_too_big'
  | 'path_unsafe'
  | 'no_folder'
  | 'folder_name'
  | 'multiple_languages'
  | 'duplicate_file'
  | 'not_json'
  | 'not_object'
  | 'too_many_keys'
  | 'wrong_file'
  | 'not_string'
  | 'code_mismatch'
  | 'bad_name'
  | 'base_language'
  | 'no_files'
  | 'unknown_file'
  | 'name_kept'
  | 'language_limit'
  | 'no_name';

/** A problem in a file. `file` is a display path, `key` the interface key (when it is about one). */
export interface FolderIssue {
  file: string;
  key?: string;
  reason: FolderReason;
}

export interface ParsedFolder {
  /** Canonical language code of the folder; null when no usable folder was found. */
  code: string | null;
  /** Name from `language.json`, NFC and trimmed. */
  name: string | null;
  /** Known keys as written (not yet normalised: the plan normalises and judges them). */
  strings: Record<string, string>;
  /** Blocking problems: nothing may be imported while there are any. */
  errors: FolderIssue[];
  /** Reported but harmless: unknown files and keys are left out (a folder of a newer version). */
  ignored: FolderIssue[];
  /** All ignored items, also those beyond the listed `ignoredShown` rows. */
  ignoredTotal: number;
}

const SAFE_SHOWN = /[^\p{L}\p{N}._\-/ ]/gu;
/** Hostile names are echoed in lists: cut and stripped of everything but letters, digits and `._-/`. */
export const shownPath = (path: string): string =>
  path.slice(0, 100).replace(SAFE_SHOWN, '?') || '?';
/** Only plain identifier-like keys are echoed back (the same rule as the strings PATCH). */
const SAFE_KEY_RE = /^[A-Za-z0-9_.]{1,64}$/;
const shownKey = (key: string) => (SAFE_KEY_RE.test(key) ? key : '?');

/** UTF-8 length without TextEncoder (not in this package's lib typings). */
function byteLength(s: string): number {
  let n = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
  }
  return n;
}

/** `null` when the path is unsafe: absolute, `..`, `.`, empty segment, backslash, drive letter, control chars. */
function splitPath(path: string): string[] | null {
  if (path.length === 0 || path.length > LOCALE_FOLDER_LIMITS.pathLength) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(path)) return null;
  const parts = path.split('/');
  for (const p of parts) {
    if (p === '' || p === '.' || p === '..' || p.trim() !== p) return null;
  }
  if (/^[A-Za-z]:/.test(parts[0]!)) return null;
  return parts;
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text) };
  } catch {
    return { ok: false };
  }
}

const GROUP_OF: Record<string, StringGroup> = {};
for (const g of STRING_GROUP_NAMES) for (const k of STRING_GROUPS[g]) GROUP_OF[k] = g;

/**
 * Reads a folder given as `path -> JSON text`. Accepts `locales/<code>/<file>.json` and
 * `<code>/<file>.json`. Everything unusual is REPORTED (errors block, `ignored` informs), nothing is
 * dropped silently. Objects built here only ever receive known keys, so `__proto__` or nested
 * objects of the input cannot reach the result.
 */
export function parseLocaleFolder(files: Record<string, string>): ParsedFolder {
  const result: ParsedFolder = {
    code: null,
    name: null,
    strings: {},
    errors: [],
    ignored: [],
    ignoredTotal: 0,
  };
  const { errors } = result;
  // The list is capped (a 58 KiB file of unknown keys must not become a 389 KB answer); the count is not.
  const ignored = {
    push(issue: FolderIssue): void {
      result.ignoredTotal += 1;
      if (result.ignored.length < LOCALE_FOLDER_LIMITS.ignoredShown) result.ignored.push(issue);
    },
  };
  const entries = Object.entries(files);

  if (entries.length > LOCALE_FOLDER_LIMITS.files) {
    errors.push({ file: '*', reason: 'too_many_files' });
    return result;
  }
  let total = 0;
  for (const [, text] of entries) total += typeof text === 'string' ? byteLength(text) : 0;
  if (total > LOCALE_FOLDER_LIMITS.totalBytes) {
    errors.push({ file: '*', reason: 'total_too_big' });
    return result;
  }

  // 1. Classify paths.
  interface Item {
    path: string;
    folder: string;
    name: string;
    text: string;
  }
  const items: Item[] = [];
  for (const [path, text] of entries) {
    const shown = shownPath(path);
    const parts = splitPath(path);
    if (!parts) {
      errors.push({ file: shown, reason: 'path_unsafe' });
      continue;
    }
    const base = parts[parts.length - 1]!;
    const stem = base.endsWith('.json') ? base.slice(0, -5) : null;
    const known =
      stem !== null && (stem === LANGUAGE_FILE || (FOLDER_GROUP_FILES as string[]).includes(stem));
    if (!known) {
      ignored.push({ file: shown, reason: 'unknown_file' });
      continue;
    }
    let folder: string | null = null;
    if (parts.length === 2) folder = parts[0]!;
    else if (parts.length === 3 && parts[0] === 'locales') folder = parts[1]!;
    if (folder === null) {
      // `board.json` at the root, or deeper than `locales/<code>/`.
      errors.push({ file: shown, reason: 'no_folder' });
      continue;
    }
    if (typeof text !== 'string') {
      errors.push({ file: shown, reason: 'not_json' });
      continue;
    }
    items.push({ path: shown, folder, name: stem!, text });
  }

  // 2. Exactly one language folder, named exactly as the canonical code.
  const folders = [...new Set(items.map((i) => i.folder))];
  if (folders.length > 1) {
    errors.push({ file: '*', reason: 'multiple_languages' });
    return result;
  }
  const folder = folders[0];
  if (folder === undefined) {
    if (errors.length === 0) errors.push({ file: '*', reason: 'no_files' });
    return result;
  }
  const code = languageCodeSchema.safeParse(folder);
  if (!code.success || code.data !== folder) {
    errors.push({ file: shownPath(folder), reason: 'folder_name' });
    return result;
  }
  result.code = code.data;
  if (code.data === FALLBACK_LANG) {
    errors.push({ file: shownPath(folder), reason: 'base_language' });
  }

  // 3. Files of the folder.
  const seen = new Set<string>();
  const keyFile = new Map<string, string>();
  for (const item of items) {
    if (seen.has(item.name)) {
      errors.push({ file: item.path, reason: 'duplicate_file' });
      continue;
    }
    seen.add(item.name);
    if (byteLength(item.text) > LOCALE_FOLDER_LIMITS.fileBytes) {
      errors.push({ file: item.path, reason: 'file_too_big' });
      continue;
    }
    const json = parseJson(item.text);
    if (!json.ok) {
      errors.push({ file: item.path, reason: 'not_json' });
      continue;
    }
    if (!isPlainObject(json.value)) {
      errors.push({ file: item.path, reason: 'not_object' });
      continue;
    }
    const obj = json.value;
    const keys = Object.keys(obj);
    if (item.name === LANGUAGE_FILE) {
      if (keys.length > LOCALE_FOLDER_LIMITS.languageKeys) {
        errors.push({ file: item.path, reason: 'too_many_keys' });
        continue;
      }
      for (const k of keys) {
        if (k !== 'code' && k !== 'name')
          ignored.push({ file: item.path, key: shownKey(k), reason: 'unknown_key' });
      }
      if (Object.hasOwn(obj, 'code') && obj.code !== code.data) {
        errors.push({ file: item.path, key: 'code', reason: 'code_mismatch' });
      }
      if (Object.hasOwn(obj, 'name')) {
        const name = languageNameSchema.safeParse(obj.name);
        if (name.success) result.name = name.data;
        else errors.push({ file: item.path, key: 'name', reason: 'bad_name' });
      }
      continue;
    }
    if (keys.length > MAX_LANGUAGE_STRINGS) {
      errors.push({ file: item.path, reason: 'too_many_keys' });
      continue;
    }
    for (const key of keys) {
      if (!isStringKey(key)) {
        ignored.push({ file: item.path, key: shownKey(key), reason: 'unknown_key' });
        continue;
      }
      const value = obj[key];
      if (GROUP_OF[key] !== item.name) {
        errors.push({ file: item.path, key, reason: 'wrong_file' });
      } else if (typeof value !== 'string') {
        errors.push({ file: item.path, key, reason: 'not_string' });
      } else if (value.length > MAX_LANGUAGE_STRING * 2) {
        errors.push({ file: item.path, key, reason: 'too_long' });
      } else {
        result.strings[key] = value;
        keyFile.set(key, item.path);
      }
    }
  }
  if (seen.size === 0 && errors.length === 0) errors.push({ file: '*', reason: 'no_files' });

  // 4. Per-key value rules: exactly those of the strings PATCH.
  const check = planStringsPatch(code.data, {}, result.strings);
  for (const e of check.errors) {
    errors.push({ file: keyFile.get(e.key) ?? '*', key: e.key, reason: e.reason });
  }
  return result;
}

export type ImportMode = 'merge' | 'replace';

export interface ImportCounts {
  /** Keys that get a value they did not have. */
  added: number;
  /** Keys whose stored value changes (a file key that falls back to the default counts here). */
  changed: number;
  /** Keys of the files that already match. */
  unchanged: number;
  /** Replace only: stored keys missing in the files that lose their override. */
  cleared: number;
}

export interface ImportPlan extends ImportCounts {
  /** The language's own overrides after the import (the input when there are errors). */
  next: PartialStrings;
  errors: { key: string; reason: StringProblem }[];
}

/**
 * What an import does to the stored overrides of `code`. `merge`: only keys present in the files
 * change. `replace`: keys missing in the files lose their override. Values are judged by
 * `planStringsPatch` (so a value equal to a built-in default is "no override"); any bad key stops
 * the whole import.
 */
export function planLocaleImport(
  code: string,
  stored: unknown,
  strings: Record<string, string>,
  mode: ImportMode,
): ImportPlan {
  const current = cleanStrings(stored);
  const patch: Record<string, string> = {};
  if (mode === 'replace') {
    for (const k of Object.keys(current)) if (!Object.hasOwn(strings, k)) patch[k] = '';
  }
  for (const [k, v] of Object.entries(strings)) patch[k] = v;
  const plan = planStringsPatch(code, current, patch);
  const empty = { added: 0, changed: 0, unchanged: 0, cleared: 0 };
  if (plan.errors.length > 0) return { ...empty, next: current, errors: plan.errors };
  let { added, changed, unchanged, cleared } = empty;
  for (const key of STRING_KEYS) {
    const before = current[key];
    const after = plan.next[key];
    const inFiles = Object.hasOwn(strings, key);
    if (before === after) {
      if (inFiles) unchanged += 1;
    } else if (before === undefined) added += 1;
    else if (after === undefined && !inFiles) cleared += 1;
    else changed += 1;
  }
  return { added, changed, unchanged, cleared, next: plan.next, errors: [] };
}

const folderPath = (code: string, name: string) => `locales/${code}/${name}.json`;
const json = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`;

/**
 * The export map `path -> JSON text`. A built-in language is exported complete (defaults plus the
 * organization's overrides), so a folder copied from `packages/shared/locales/en` and an export of
 * `en` are the same strings. Any other language lists EVERY key and leaves untranslated ones as
 * `""` (a template for the translator; on import `""` means "not translated", so the round trip
 * changes nothing).
 */
export function buildLocaleFiles(code: string, name: string, own: unknown): Record<string, string> {
  const builtin = (['uk', 'en'] as string[]).includes(code);
  const mine = cleanStrings(own);
  const effective = builtin ? resolveStrings(code, own) : null;
  const out: Record<string, string> = {};
  for (const group of STRING_GROUP_NAMES) {
    const obj: Record<string, string> = {};
    for (const key of STRING_GROUPS[group])
      obj[key] = effective ? effective[key] : (mine[key] ?? '');
    out[folderPath(code, group)] = json(obj);
  }
  out[folderPath(code, LANGUAGE_FILE)] = json({ code, name });
  return out;
}

/** Body of `POST /api/languages/import/{preview,commit}`: the files as text, never trusted. */
export const localeImportRequestSchema = z
  .object({
    files: z
      .record(
        z.string().max(LOCALE_FOLDER_LIMITS.pathLength),
        z.string().max(LOCALE_FOLDER_LIMITS.fileBytes * 2),
      )
      .refine((o) => Object.keys(o).length <= LOCALE_FOLDER_LIMITS.files, {
        message: 'Забагато файлів',
      }),
    mode: z.enum(['merge', 'replace']).default('merge'),
    /** Name for a language that does not exist yet and has no `language.json`. */
    name: languageNameSchema.optional(),
    /** Commit only: the counts the user confirmed in the preview; a different result is refused. */
    expect: z
      .object({
        added: z.number().int().min(0),
        changed: z.number().int().min(0),
        cleared: z.number().int().min(0),
      })
      .strict()
      .optional(),
  })
  .strict();
export type LocaleImportRequest = z.input<typeof localeImportRequestSchema>;

export const localeImportPreviewSchema = z.object({
  code: z.string(),
  name: z.string().nullable(),
  exists: z.boolean(),
  builtin: z.boolean(),
  mode: z.enum(['merge', 'replace']),
  added: z.number().int(),
  changed: z.number().int(),
  unchanged: z.number().int(),
  cleared: z.number().int(),
  /** The language would be created: a name is required (from `language.json` or the dialog). */
  needsName: z.boolean(),
  errors: z.array(z.object({ file: z.string(), key: z.string().optional(), reason: z.string() })),
  ignored: z.array(z.object({ file: z.string(), key: z.string().optional(), reason: z.string() })),
  /** Ignored items in all (the list above is cut at 100 rows). */
  ignoredTotal: z.number().int().default(0),
});
export type LocaleImportPreview = z.infer<typeof localeImportPreviewSchema>;

export const localeImportCommitSchema = z.object({
  code: z.string(),
  created: z.boolean(),
  added: z.number().int(),
  changed: z.number().int(),
  unchanged: z.number().int(),
  cleared: z.number().int(),
});
export type LocaleImportCommit = z.infer<typeof localeImportCommitSchema>;

export const localeExportSchema = z.object({
  code: z.string(),
  name: z.string(),
  files: z.record(z.string(), z.string()),
});
export type LocaleExport = z.infer<typeof localeExportSchema>;
