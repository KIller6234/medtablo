import { transliterateName } from '@medtablo/shared';
import type { LocalField } from '../i18n.js';

type FieldFn = (
  tr: Record<string, Record<string, string | undefined> | undefined> | undefined,
  field: string,
  base: string,
) => LocalField;

/**
 * The teacher on the English board: a manual translation wins, otherwise the Ukrainian name is
 * transliterated (Resolution No. 55 via `transliterateName`); other languages show the original.
 * Text that is already Latin is kept as is.
 */
export function teacherField(
  code: string,
  field: FieldFn,
  tr: Record<string, Record<string, string | undefined> | undefined> | undefined,
  base: string,
): LocalField {
  const own = field(tr, 'teacher', base);
  if (code !== 'en' || own.lang === 'en') return own;
  return { text: latin(own.text), lang: 'en', attrs: {} };
}

const cache = new Map<string, string>();
/**
 * The transliterated name: an initial that is only a soft sign leaves a lone dot behind ("Ye. ."), which is dropped.
 * The result is cached by the source string, the board asks for the same few names every second.
 */
function latin(text: string): string {
  const known = cache.get(text);
  if (known !== undefined) return known;
  const out = transliterateName(text)
    .replace(/(^|\s)\.+(?=\s|$)/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (cache.size > 2000) cache.clear();
  cache.set(text, out);
  return out;
}
