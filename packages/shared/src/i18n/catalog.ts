import { z } from 'zod';
import ukAlert from '../../locales/uk/alert.json' with { type: 'json' };
import ukBoard from '../../locales/uk/board.json' with { type: 'json' };
import ukSystem from '../../locales/uk/system.json' with { type: 'json' };
import enAlert from '../../locales/en/alert.json' with { type: 'json' };
import enBoard from '../../locales/en/board.json' with { type: 'json' };
import enSystem from '../../locales/en/system.json' with { type: 'json' };
import {
  STRING_KEYS,
  STRING_PLACEHOLDERS,
  type PartialStrings,
  type StringKey,
  type Strings,
} from './keys.js';

/** Built-in languages: `uk` is the fallback of every missing string, `en` is the second built-in. */
export const FALLBACK_LANG = 'uk';
export const BUILTIN_CODES = ['uk', 'en'] as const;

// Typed as full sets: a key missing from a file is a compile error here, an extra key is a test failure.
export const BUILTIN_STRINGS: Record<(typeof BUILTIN_CODES)[number], Strings> = {
  uk: { ...ukBoard, ...ukSystem, ...ukAlert },
  en: { ...enBoard, ...enSystem, ...enAlert },
};

const KNOWN = new Set<string>(STRING_KEYS);
export const isStringKey = (k: string): k is StringKey => KNOWN.has(k);

/** What the database/admin may store for a language: any object, only known keys are kept. */
export function cleanStrings(raw: unknown): PartialStrings {
  const parsed = z.record(z.string(), z.unknown()).safeParse(raw);
  const out: PartialStrings = {};
  if (!parsed.success) return out;
  for (const [k, v] of Object.entries(parsed.data)) {
    if (isStringKey(k) && typeof v === 'string' && v.trim() !== '') out[k] = v;
  }
  return out;
}

/** Placeholders of a template, e.g. "Сторінка {p} з {n}" -> ["p", "n"]. */
export const placeholdersOf = (template: string): string[] =>
  [...template.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!);

/** `locale` feeds Intl: a value Intl rejects is dropped (it would throw on the board). */
function validLocale(value: string): boolean {
  try {
    return Intl.getCanonicalLocales(value).length === 1;
  } catch {
    return false;
  }
}

/** A translation may not lose or invent a placeholder: such a string is dropped (uk is shown). */
function keepsPlaceholders(key: StringKey, value: string): boolean {
  const need = [...(STRING_PLACEHOLDERS[key] ?? [])].sort().join(',');
  if (key === 'locale') return validLocale(value);
  return placeholdersOf(value).sort().join(',') === need;
}

/** Why a (trimmed, NFC) value cannot be stored for `key`: it loses/invents a placeholder, or is no valid
 *  `locale`. Null = fine. The admin write path and `resolveStrings` use the same rule. */
export function stringValueProblem(
  key: StringKey,
  value: string,
): 'placeholders' | 'locale' | null {
  if (keepsPlaceholders(key, value)) return null;
  return key === 'locale' ? 'locale' : 'placeholders';
}

/**
 * Strings of one language ready for drawing: per key, the language's own value, else (for a
 * built-in code) its built-in default, else Ukrainian. An empty value counts as "not translated".
 */
export function resolveStrings(code: string, own?: unknown): Strings {
  const builtin = (BUILTIN_STRINGS as Record<string, Strings | undefined>)[code];
  const mine = cleanStrings(own);
  const out = { ...BUILTIN_STRINGS[FALLBACK_LANG], ...builtin } as Strings;
  for (const k of STRING_KEYS) {
    const v = mine[k];
    if (v !== undefined && keepsPlaceholders(k, v)) out[k] = v;
  }
  return out;
}

export type Vars = Record<string, string | number>;
export const format = (template: string, vars?: Vars): string =>
  vars
    ? template.replace(/\{(\w+)\}/g, (m, name: string) => (name in vars ? String(vars[name]) : m))
    : template;

/** `t('page', { p: 1, n: 3 })`. */
export type Translate = (key: StringKey, vars?: Vars) => string;
export const makeTranslate =
  (strings: Strings): Translate =>
  (key, vars) =>
    format(strings[key], vars);

/** Counter for the admin list: a built-in language is complete by the catalogue (uk/en), any other
 *  language counts its own strings (built-in rows hold only overrides). */
export const countTranslatedOf = (code: string, own: unknown): number =>
  code in BUILTIN_STRINGS ? STRING_KEYS.length : countTranslated(own);

/** Number of strings a language has translated itself (admin counter "34 of 52", task 4.3). */
export const countTranslated = (own: unknown): number => Object.keys(cleanStrings(own)).length;
