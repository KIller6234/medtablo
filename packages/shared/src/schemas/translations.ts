import { z } from 'zod';
import { FALLBACK_LANG } from '../i18n/catalog.js';
import { LANGUAGE_CODE_PATTERN, MAX_LANGUAGE_CODE } from '../i18n/limits.js';
import { ORGANIZATION_LIMITS, orgText } from './appearance.js';
import { DOCTOR_LIMITS } from './doctor.js';
import { floorNameText, shelterText } from './floor.js';
import { nfc, UNSAFE_TEXT_ERROR, UNSAFE_TEXT_RE } from './text.js';

/** Translatable fields per entity (the Ukrainian source lives in the entity columns). */
export const TRANSLATION_FIELDS = {
  doctor: ['spec', 'name', 'note'],
  floor: ['name', 'shelter'],
  organization: ['name', 'subtitle'],
} as const;
export type TranslationKind = keyof typeof TRANSLATION_FIELDS;
type FieldOf<K extends TranslationKind> = (typeof TRANSLATION_FIELDS)[K][number];

/** Translations never go beyond this many languages per row (a read bound, not a product limit). */
const MAX_STORED_LANGS = 100;

const plain = (max: number) =>
  nfc(
    z
      .string()
      .trim()
      .max(max)
      .refine((v) => !UNSAFE_TEXT_RE.test(v), { message: UNSAFE_TEXT_ERROR }),
  );

/** One translated value: same limits and rules as the Ukrainian field, but blank is allowed (it
 *  means "no translation"). */
const FIELD_SCHEMAS = {
  doctor: {
    spec: plain(DOCTOR_LIMITS.spec),
    name: plain(DOCTOR_LIMITS.name),
    note: plain(DOCTOR_LIMITS.note),
  },
  floor: { name: floorNameText, shelter: shelterText },
  organization: {
    name: orgText(ORGANIZATION_LIMITS.name),
    subtitle: orgText(ORGANIZATION_LIMITS.subtitle),
  },
} as const satisfies Record<TranslationKind, Record<string, z.ZodType<string>>>;

const fieldSchema = (kind: TranslationKind, field: string): z.ZodType<string> | undefined => {
  const fields = FIELD_SCHEMAS[kind] as Record<string, z.ZodType<string> | undefined>;
  return Object.hasOwn(fields, field) ? fields[field] : undefined;
};

/** A language key of a translations record: valid code, never `uk` (the base text), never `__proto__`. */
export const isTranslationLang = (lang: unknown): lang is string =>
  typeof lang === 'string' &&
  lang !== FALLBACK_LANG &&
  lang.length <= MAX_LANGUAGE_CODE &&
  LANGUAGE_CODE_PATTERN.test(lang);

const isPlain = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

type Tr = Record<string, Record<string, string>>;

/** Valid, normalised, non-empty fields of one language object. */
function cleanLang(kind: TranslationKind, raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isPlain(raw)) return out;
  for (const field of TRANSLATION_FIELDS[kind]) {
    if (!Object.hasOwn(raw, field)) continue;
    const v = raw[field];
    if (typeof v !== 'string') continue;
    const parsed = fieldSchema(kind, field)?.safeParse(v);
    if (parsed?.success && parsed.data !== '') out[field] = parsed.data;
  }
  return out;
}

/**
 * Stored `translations` of a row, read tolerantly: anything that does not fit (bad language code,
 * `uk`, unknown field, wrong type, over the limit, unsafe text, blank) is dropped, so one damaged
 * row can never break a screen or the admin list.
 */
export function cleanTranslations(raw: unknown, kind: TranslationKind): Tr {
  const out: Tr = {};
  if (!isPlain(raw)) return out;
  let n = 0;
  for (const lang of Object.keys(raw)) {
    if (!isTranslationLang(lang)) continue;
    const fields = cleanLang(kind, raw[lang]);
    if (Object.keys(fields).length === 0) continue;
    if (++n > MAX_STORED_LANGS) break;
    out[lang] = fields;
  }
  return out;
}

/**
 * What a board needs of a row's stored translations (4.3d): cleaned like `cleanTranslations`, then
 * cut to `langs` (the rotation; `uk` never appears), `undefined` when nothing is left, so the field
 * is simply omitted from the state JSON.
 */
export function translationsFor(
  raw: unknown,
  kind: TranslationKind,
  langs: readonly string[],
): Tr | undefined {
  if (langs.length === 0 || !isPlain(raw)) return undefined;
  // Only the asked languages are looked at, BEFORE any parsing: stored languages outside the
  // rotation (maybe damaged, maybe many) cost nothing on the 30 s poll.
  const picked: Record<string, unknown> = {};
  for (const lang of langs) {
    if (isTranslationLang(lang) && Object.hasOwn(raw, lang)) picked[lang] = raw[lang];
  }
  const all = cleanTranslations(picked, kind);
  const out: Tr = {};
  for (const lang of langs) if (Object.hasOwn(all, lang)) out[lang] = all[lang]!;
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Merges a per-field patch (already validated by the patch schema) into the stored value for one
 * language. Blank deletes a field; an emptied language object is removed; other languages are
 * copied untouched. `changed` is false when the patch changes nothing (nothing to write).
 */
export function applyTranslationPatch(
  stored: unknown,
  lang: string,
  patch: Partial<Record<string, string>>,
  kind: TranslationKind,
): { next: Record<string, unknown>; changed: boolean } {
  if (!isTranslationLang(lang)) throw new Error(`Invalid translation language: ${lang}`);
  const base: Record<string, unknown> = isPlain(stored) ? { ...stored } : {};
  const current = Object.hasOwn(base, lang) ? cleanLang(kind, base[lang]) : {};
  const mine = { ...current };
  for (const field of TRANSLATION_FIELDS[kind]) {
    const v = patch[field];
    if (v === undefined) continue;
    const parsed = fieldSchema(kind, field)?.parse(v) ?? '';
    if (parsed === '') delete mine[field];
    else mine[field] = parsed;
  }
  const changed = TRANSLATION_FIELDS[kind].some((f) => mine[f] !== current[f]);
  if (!changed) return { next: base, changed: false };
  if (Object.keys(mine).length === 0) delete base[lang];
  else base[lang] = mine;
  return { next: base, changed: true };
}

/** Removes one language from a stored value (language deleted). Other keys are kept as they are. */
export function removeLanguageFromTranslations(
  stored: unknown,
  lang: string,
): { next: Record<string, unknown>; changed: boolean } {
  const base: Record<string, unknown> = isPlain(stored) ? { ...stored } : {};
  if (!Object.hasOwn(base, lang)) return { next: base, changed: false };
  delete base[lang];
  return { next: base, changed: true };
}

/** Same as `countTranslationFields` for a row that was already cleaned (lists clean each row once). */
export function countCleanedFields(
  kind: TranslationKind,
  base: Partial<Record<string, string>>,
  cleaned: Tr,
  lang: string,
): { done: number; total: number } {
  const mine = Object.hasOwn(cleaned, lang) ? cleaned[lang]! : {};
  let done = 0;
  let total = 0;
  for (const f of TRANSLATION_FIELDS[kind]) {
    if ((base[f] ?? '').trim() === '') continue;
    total += 1;
    if (mine[f] !== undefined) done += 1;
  }
  return { done, total };
}

/** How many Ukrainian base fields are filled (`total`) and have a translation in `lang` (`done`). */
export const countTranslationFields = (
  kind: TranslationKind,
  base: Partial<Record<string, string>>,
  stored: unknown,
  lang: string,
): { done: number; total: number } =>
  countCleanedFields(kind, base, cleanTranslations(stored, kind), lang);

const rowId = z.string().min(1).max(64);
const optional = <K extends TranslationKind>(kind: K, f: FieldOf<K>) =>
  (FIELD_SCHEMAS[kind] as Record<string, z.ZodType<string>>)[f]!.optional();

/** Row limits of one PATCH (one language, only changed rows): the whole doctor table fits. */
export const TRANSLATIONS_PATCH_LIMITS = {
  doctors: DOCTOR_LIMITS.perOrganization,
  floors: 100,
} as const;

const uniqueIds = (rows: { id: string }[]) => new Set(rows.map((r) => r.id)).size === rows.length;

export const doctorTranslationRowSchema = z
  .object({
    id: rowId,
    spec: optional('doctor', 'spec'),
    name: optional('doctor', 'name'),
    note: optional('doctor', 'note'),
  })
  .strict();
export const floorTranslationRowSchema = z
  .object({ id: rowId, name: optional('floor', 'name'), shelter: optional('floor', 'shelter') })
  .strict();
export const organizationTranslationSchema = z
  .object({
    name: optional('organization', 'name'),
    subtitle: optional('organization', 'subtitle'),
  })
  .strict();

/** PATCH /api/languages/:code/translations body. `translations`, `organizationId`, Ukrainian columns are refused. */
export const translationsPatchSchema = z
  .object({
    doctors: z
      .array(doctorTranslationRowSchema)
      .max(TRANSLATIONS_PATCH_LIMITS.doctors)
      .refine(uniqueIds, { message: 'Повторювані id' })
      .optional(),
    floors: z
      .array(floorTranslationRowSchema)
      .max(TRANSLATIONS_PATCH_LIMITS.floors)
      .refine(uniqueIds, { message: 'Повторювані id' })
      .optional(),
    organization: organizationTranslationSchema.optional(),
  })
  .strict()
  .refine(
    (v) => v.doctors !== undefined || v.floors !== undefined || v.organization !== undefined,
    {
      message: 'Немає даних для збереження',
    },
  );
export type TranslationsPatch = z.output<typeof translationsPatchSchema>;
export type TranslationsPatchInput = z.input<typeof translationsPatchSchema>;
