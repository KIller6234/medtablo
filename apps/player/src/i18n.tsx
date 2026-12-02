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

/** The language the board is drawn in right now (rotation between languages arrives with 4.2). */
export interface I18n {
  code: string;
  /** BCP 47 tag for Intl (dates, weekday names). */
  locale: string;
  strings: Strings;
  t: Translate;
  /** Mon..Fri column headings. */
  days: string[];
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
  };
}

/** Before the first state (pairing, loading) there is no language list: built-in Ukrainian. */
export const DEFAULT_I18N: I18n = makeI18n(FALLBACK_LANG);

/** Current language = the first enabled one the server sent (Ukrainian by default). */
export function i18nOf(state: Pick<PlayerState, 'languages'> | null): I18n {
  const first = state?.languages?.[0];
  return first ? makeI18n(first.code, first.strings) : DEFAULT_I18N;
}

const Ctx = createContext<I18n>(DEFAULT_I18N);
export const I18nProvider = ({ value, children }: { value: I18n; children: ReactNode }) => (
  <Ctx.Provider value={value}>{children}</Ctx.Provider>
);
export const useI18n = () => useContext(Ctx);
