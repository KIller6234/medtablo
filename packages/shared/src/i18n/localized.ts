import { FALLBACK_LANG } from './catalog.js';

/** Per-entity translations as stored on doctors, floors and the organization: `{ [lang]: { field } }`. */
export type FieldTranslations<F extends string = string> = Record<
  string,
  Partial<Record<F, string>> | undefined
>;

/**
 * The text of one field in `lang`: its translation, or the Ukrainian base text when there is none
 * (a missing or blank translation counts as none). `lang` tells which language the text really is
 * in, so the board can mark a Ukrainian name inside an English page with `lang="uk"`.
 */
export function localized<F extends string>(
  translations: FieldTranslations<F> | undefined,
  lang: string,
  field: F,
  base: string,
): { text: string; lang: string } {
  if (lang !== FALLBACK_LANG) {
    const own = translations?.[lang]?.[field];
    if (typeof own === 'string' && own.trim() !== '') return { text: own, lang };
  }
  return { text: base, lang: FALLBACK_LANG };
}
