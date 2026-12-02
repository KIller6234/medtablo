import { z } from 'zod';

/**
 * Control, format (bidi marks/overrides, zero-width, BOM, soft hyphen), private-use, unassigned and
 * line/paragraph separators: text spoofing on the screens.
 */
export const UNSAFE_TEXT_RE = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}]/u;
export const UNSAFE_TEXT_ERROR = 'Текст містить недопустимі керівні символи';

/** Wraps a string schema so the text is NFC-normalised BEFORE it is validated and stored: the same
 *  word typed with combining marks or precomposed gets the same length, checks and value. */
export const nfc = <T extends z.ZodType<unknown, string>>(inner: T) =>
  z
    .string()
    .transform((v) => v.normalize('NFC'))
    .pipe(inner);
