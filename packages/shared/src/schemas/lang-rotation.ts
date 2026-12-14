import { z } from 'zod';
import { FALLBACK_LANG } from '../i18n/catalog.js';
import {
  LANGUAGE_CODE_PATTERN,
  MAX_LANGUAGE_CODE,
  MAX_LANGUAGE_NAME,
  MAX_PLAYER_LANGUAGES,
} from '../i18n/limits.js';
import { boardViewSchema, boardViewUpdateSchema } from './board-view.js';

/** SPEC 6.2.4: the board switches language every 10..60 s. */
export const LANG_ROTATION_SECONDS = { min: 10, max: 60 } as const;

/** What the prototype starts with (`langMode`): Ukrainian and English every 15 s. */
export const DEFAULT_LANG_ROTATION = { langs: ['uk', 'en'], seconds: 15 } as const;

const codeSchema = z.string().max(MAX_LANGUAGE_CODE).regex(LANGUAGE_CODE_PATTERN);

/**
 * `Settings.langRotation`: languages in rotation order and the interval. The shape only; that a
 * code is an enabled language of the organization is checked by the server (it knows the rows).
 */
export const langRotationSchema = z.object({
  langs: z
    .array(codeSchema)
    .min(1)
    .max(MAX_PLAYER_LANGUAGES)
    .refine((a) => new Set(a).size === a.length, { message: 'duplicate language' }),
  seconds: z.number().int().min(LANG_ROTATION_SECONDS.min).max(LANG_ROTATION_SECONDS.max),
});
export type LangRotation = z.infer<typeof langRotationSchema>;

/** The switch of the nightly board reload (R1.8b): alone in its own PUT body. */
export const nightReloadUpdateSchema = z.object({ nightReload: z.boolean() }).strict();
export type NightReloadUpdate = z.infer<typeof nightReloadUpdateSchema>;

/** Stored in `Settings.langRotation.nightReload`; absent or not a boolean = ON (the default). */
export const toNightReload = (v: unknown): boolean => v !== false;

/** PUT body: either both rotation fields (nothing else) or only the nightly reload switch. */
export const langRotationUpdateSchema = z.union([
  langRotationSchema.strict(),
  nightReloadUpdateSchema,
  boardViewUpdateSchema,
]);
export type LangRotationUpdate = z.input<typeof langRotationUpdateSchema>;

/** A stored value may be anything (older data, manual edit): bad parts fall back to the default. */
export function toLangRotation(stored: unknown): LangRotation {
  const o = (stored && typeof stored === 'object' ? stored : {}) as Record<string, unknown>;
  const seconds = langRotationSchema.shape.seconds.safeParse(o.seconds);
  const raw = Array.isArray(o.langs) ? o.langs : null;
  const langs = raw
    ? [...new Set(raw.filter((c): c is string => codeSchema.safeParse(c).success))].slice(
        0,
        MAX_PLAYER_LANGUAGES,
      )
    : [];
  return {
    langs: raw
      ? langs.length > 0
        ? langs
        : [...DEFAULT_LANG_ROTATION.langs]
      : [...DEFAULT_LANG_ROTATION.langs],
    seconds: seconds.success ? seconds.data : DEFAULT_LANG_ROTATION.seconds,
  };
}

/**
 * The languages that really rotate: the chosen ones that still exist and are enabled, in the
 * chosen order. Nothing left = Ukrainian (always there, the fallback of every string).
 */
export function effectiveLangs(langs: readonly string[], available: readonly string[]): string[] {
  const ok = new Set(available);
  const out = [...new Set(langs)].filter((c) => ok.has(c));
  return out.length > 0 ? out : [FALLBACK_LANG];
}

/** The limits are re-exported so the admin form and the server read the same numbers. */
export const LANG_ROTATION_MAX_LANGS = MAX_PLAYER_LANGUAGES;

/** GET/PUT answer: the effective rotation plus the languages the admin may pick from. */
export const langRotationViewSchema = langRotationSchema.extend({
  /** Nightly board reload (R1.8b); an older server sends none, which means on. */
  nightReload: z.boolean().default(true),
  /** Rows per page and page period (R1.7); null = never saved (the board fills pages by height). */
  boardView: boardViewSchema.nullable().default(null),
  available: z
    .array(z.object({ code: codeSchema, name: z.string().max(MAX_LANGUAGE_NAME) }))
    .max(100),
});
export type LangRotationView = z.infer<typeof langRotationViewSchema>;
