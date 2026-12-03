import {
  DAY_KEYS,
  FALLBACK_LANG,
  makeTranslate,
  resolveStrings,
  type PlayerState,
  type StringKey,
  type Strings,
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
   * Language of the schedule DATA (specialties, names, notes): Ukrainian until a translation
   * exists (4.3 fills `localized`). Undefined = the same as the page, no attribute needed.
   */
  dataLang: string | undefined;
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
    dataLang: code === FALLBACK_LANG ? undefined : FALLBACK_LANG,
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
