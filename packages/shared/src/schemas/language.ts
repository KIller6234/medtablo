import { z } from 'zod';
import { BUILTIN_STRINGS, cleanStrings, isStringKey, stringValueProblem } from '../i18n/catalog.js';
import type { PartialStrings, StringKey } from '../i18n/keys.js';
import {
  LANGUAGE_CODE_PATTERN,
  MAX_LANGUAGE_CODE,
  MAX_LANGUAGE_NAME,
  MAX_LANGUAGE_STRING,
  MAX_LANGUAGE_STRINGS,
} from '../i18n/limits.js';
import { nfc, UNSAFE_TEXT_ERROR, UNSAFE_TEXT_RE } from './text.js';

/** Code as the admin types it: trimmed, canonicalised by Intl (`pt-br` -> `pt-BR`), then the
 *  database pattern. Anything Intl rejects or the pattern does not allow is refused. */
export const languageCodeSchema = z
  .string()
  .max(64)
  .transform((v, ctx) => {
    try {
      const [canonical, ...rest] = Intl.getCanonicalLocales(v.trim());
      if (canonical !== undefined && rest.length === 0) return canonical;
    } catch {
      // falls through to the issue below
    }
    ctx.addIssue({ code: 'custom', message: 'Некоректний код мови' });
    return z.NEVER;
  })
  .pipe(
    z
      .string()
      .max(MAX_LANGUAGE_CODE)
      .regex(LANGUAGE_CODE_PATTERN, { message: 'Некоректний код мови' }),
  );

/** `:code` in a URL: the exact stored form (no canonicalisation, so a lookup never guesses). */
export const languageCodeParamSchema = z
  .string()
  .max(MAX_LANGUAGE_CODE)
  .regex(LANGUAGE_CODE_PATTERN, { message: 'Некоректний код мови' });

export const languageNameSchema = nfc(
  z
    .string()
    .trim()
    .min(1, 'Вкажіть назву мови')
    .max(MAX_LANGUAGE_NAME, `Не більше ${MAX_LANGUAGE_NAME} символів`)
    .refine((v) => !UNSAFE_TEXT_RE.test(v), { message: UNSAFE_TEXT_ERROR }),
);

/** POST /api/languages: only the two fields, `builtin`/`enabled`/`strings` are the server's. */
export const languageCreateSchema = z
  .object({ code: languageCodeSchema, name: languageNameSchema })
  .strict();
export type LanguageCreate = z.input<typeof languageCreateSchema>;

/** PATCH /api/languages/:code: the code is immutable. */
export const languageUpdateSchema = z
  .object({ name: languageNameSchema, enabled: z.boolean() })
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Немає полів для зміни' });
export type LanguageUpdate = z.input<typeof languageUpdateSchema>;

/** One row of GET /api/languages. `done/total` per area are Ukrainian base fields with a translation. */
const counter = z.object({ done: z.number().int().min(0), total: z.number().int().min(0) });
export const languageListItemSchema = z.object({
  code: z.string(),
  name: z.string(),
  enabled: z.boolean(),
  builtin: z.boolean(),
  inRotation: z.boolean(),
  strings: counter,
  doctors: counter,
  floors: counter,
});
export type LanguageListItem = z.infer<typeof languageListItemSchema>;
export const languageListResponseSchema = z.object({ items: z.array(languageListItemSchema) });
export type LanguageListResponse = z.infer<typeof languageListResponseSchema>;

/** Day names sit in narrow columns of the board: 12 characters ("Mo, Di, Mi"), the rest 500. */
export const STRING_MAX_LENGTH: Partial<Record<StringKey, number>> = {
  day1: 12,
  day2: 12,
  day3: 12,
  day4: 12,
  day5: 12,
  locale: MAX_LANGUAGE_CODE,
};
export const maxLengthOfString = (key: StringKey): number =>
  STRING_MAX_LENGTH[key] ?? MAX_LANGUAGE_STRING;

/**
 * PATCH /api/languages/:code/strings body. Only the shape is checked here; each key is judged by
 * `planStringsPatch` so the answer can name every bad key (`invalid_strings`, all or nothing).
 */
export const stringsPatchSchema = z
  .object({
    strings: z.record(z.string().max(64), z.string().max(MAX_LANGUAGE_STRING * 2)).refine((o) => {
      const n = Object.keys(o).length;
      return n >= 1 && n <= MAX_LANGUAGE_STRINGS;
    }),
  })
  .strict();
export type StringsPatch = z.input<typeof stringsPatchSchema>;

/** Keys that may be echoed back in error details. */
const SAFE_KEY_RE = /^[A-Za-z0-9_.]{1,64}$/;

export type StringProblem = 'unknown_key' | 'too_long' | 'unsafe' | 'placeholders' | 'locale';
export interface StringPatchError {
  key: string;
  reason: StringProblem;
}
export interface StringsPlan {
  errors: StringPatchError[];
  /** The language's own overrides after the patch (the input row when there are errors). */
  next: PartialStrings;
  /** Keys whose stored value differs after the patch (0 = nothing to write, nothing to journal). */
  changed: number;
}

/**
 * Applies a per-key patch to the stored overrides. `""` (or whitespace) removes an override; for a
 * built-in language a value equal to its default is "no override" too, so later edits of the
 * repository files still reach the database. Nothing is applied when any key is bad.
 */
export function planStringsPatch(
  code: string,
  stored: unknown,
  patch: Record<string, string>,
): StringsPlan {
  const current = cleanStrings(stored);
  const builtin = Object.hasOwn(BUILTIN_STRINGS, code)
    ? (BUILTIN_STRINGS as Record<string, Record<StringKey, string>>)[code]
    : undefined;
  const next: PartialStrings = { ...current };
  const errors: StringPatchError[] = [];
  let changed = 0;
  for (const [key, raw] of Object.entries(patch)) {
    if (!isStringKey(key)) {
      // The answer echoes the key: only plain identifier-like keys, never arbitrary characters.
      errors.push({ key: SAFE_KEY_RE.test(key) ? key : '?', reason: 'unknown_key' });
      continue;
    }
    const value = typeof raw === 'string' ? raw.normalize('NFC').trim() : '';
    let wanted: string | undefined = value;
    if (value === '' || (builtin !== undefined && value === builtin[key])) wanted = undefined;
    else if (UNSAFE_TEXT_RE.test(value)) {
      errors.push({ key, reason: 'unsafe' });
      continue;
    } else if ([...value].length > maxLengthOfString(key)) {
      errors.push({ key, reason: 'too_long' });
      continue;
    } else {
      const problem = stringValueProblem(key, value);
      if (problem) {
        errors.push({ key, reason: problem });
        continue;
      }
    }
    if (current[key] === wanted) continue;
    changed += 1;
    if (wanted === undefined) delete next[key];
    else next[key] = wanted;
  }
  return errors.length > 0 ? { errors, next: current, changed: 0 } : { errors, next, changed };
}
