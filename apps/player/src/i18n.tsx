import {
  DAY_KEYS,
  FALLBACK_LANG,
  localized,
  makeTranslate,
  resolveStrings,
  type PlayerState,
  type StringKey,
  type Strings,
  type FieldTranslations,
  type Translate,
} from '@medtablo/shared';
import { createContext, useContext, type ReactNode } from 'react';
import { rotationOf } from './rotation.js';

/** The language the board is drawn in right now (the rotation of `rotation.ts` picks it). */
export interface I18n {
  code: string;
  /** BCP 47 tag for Intl (dates, weekday names). */
  locale: string;
  strings: Strings;
  t: Translate;
  /** Mon..Fri column headings. */
  days: string[];
  /**
   * One translatable field of an entity (doctor, floor, organization) in the current language,
   * Ukrainian when that field has no translation (per field, not per row). Spread `attrs` on the
   * element that holds `text`.
   */
  field: <F extends string>(
    tr: FieldTranslations<F> | undefined,
    field: F,
    base: string,
  ) => LocalField;
}

export interface LocalField {
  text: string;
  /** The language the text really is in (the page language or `uk`). */
  lang: string;
  /** What to spread on the element: `lang` only when the text is not in the page language
   *  (a Ukrainian fallback inside another language), `dir="auto"` whenever `lang` is set or the text is
   *  translated, so right to left languages (ar, he) lay out correctly in a cell. */
  attrs: { lang?: string; dir?: 'auto' };
}

/**
 * The text of `field` for a board drawn in `page` (the language code of the page). Pure; the
 * alert screen (6.x) uses it for the organization name and the shelter text as well.
 */
export function localField<F extends string>(
  page: string,
  tr: FieldTranslations<F> | undefined,
  field: F,
  base: string,
): LocalField {
  const { text, lang } = localized(tr, page, field, base);
  const attrs: LocalField['attrs'] = {};
  if (lang !== page) attrs.lang = lang;
  // Whenever a fragment names its language it also gets `dir="auto"` (also the Ukrainian fallback).
  if (attrs.lang !== undefined || lang !== FALLBACK_LANG) attrs.dir = 'auto';
  return { text, lang, attrs };
}

export function makeI18n(code: string, own?: unknown): I18n {
  const strings = resolveStrings(code, own);
  const t = makeTranslate(strings);
  return {
    code,
    locale: strings.locale,
    strings,
    t,
    days: DAY_KEYS.map((k: StringKey) => strings[k]),
    field: (tr, field, base) => localField(code, tr, field, base),
  };
}

/** Before the first state (pairing, loading) there is no language list: built-in Ukrainian. */
export const DEFAULT_I18N: I18n = makeI18n(FALLBACK_LANG);

/**
 * The i18n of language `code` taken from the state's language data. Without a code: the first
 * language of the rotation (what a state cached before 4.2, or a single-language board, shows).
 */
export function i18nOf(
  state: (Pick<PlayerState, 'languages'> & Partial<Pick<PlayerState, 'langRotation'>>) | null,
  code?: string,
): I18n {
  if (!state?.languages?.length) return code ? makeI18n(code) : DEFAULT_I18N;
  const want = code ?? rotationOf(state).langs[0]!;
  const lang = state.languages.find((l) => l.code === want);
  return makeI18n(want, lang?.strings);
}

const Ctx = createContext<I18n>(DEFAULT_I18N);
export const I18nProvider = ({ value, children }: { value: I18n; children: ReactNode }) => (
  <Ctx.Provider value={value}>{children}</Ctx.Provider>
);
export const useI18n = () => useContext(Ctx);
