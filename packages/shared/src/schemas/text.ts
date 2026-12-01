/** Control, format (bidi marks/overrides, zero-width, BOM, soft hyphen) and line/paragraph separators: text spoofing on the screens. */
export const UNSAFE_TEXT_RE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
export const UNSAFE_TEXT_ERROR = 'Текст містить недопустимі керівні символи';
