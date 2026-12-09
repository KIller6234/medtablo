// CSV for Excel (СА-13): RFC 4180 quoting plus protection against formula injection. A journal
// holds text typed by clinics (names, reasons), so a cell may try to become a formula when opened.
// A leading apostrophe makes Excel and LibreOffice show the cell as text; it is part of the data
// then (documented in docs/SECURITY.md), which is the accepted price of a safe file.

const BOM = String.fromCharCode(0xfeff);

/**
 * Removed from every value: NUL and the other C0/C1 controls (not TAB, CR, LF), soft hyphen,
 * Arabic letter mark, zero-width and bidi marks, line/paragraph separators, word joiners and a
 * BOM inside the value. Listed as code points: the source holds no invisible characters.
 */
const UNSAFE_RANGES: readonly (readonly [number, number])[] = [
  [0x00, 0x08],
  [0x0b, 0x0c],
  [0x0e, 0x1f],
  [0x7f, 0x9f],
  [0xad, 0xad],
  [0x61c, 0x61c],
  [0x200b, 0x200f],
  [0x2028, 0x2029],
  [0x202a, 0x202e],
  [0x2060, 0x2064],
  [0x2066, 0x2069],
  [0xfeff, 0xfeff],
];
const hex = (n: number) => `\\u${n.toString(16).padStart(4, '0')}`;
const UNSAFE_CHARS = new RegExp(
  `[${UNSAFE_RANGES.map(([from, to]) => `${hex(from)}-${hex(to)}`).join('')}]`,
  'g',
);
/** A cell that a spreadsheet would read as a formula; `\s` is every Unicode space, NBSP included. */
const AT_START = /^\s*[=+\-@]|^[\t\r]/;
/** The same for a line inside a cell. */
const AFTER_BREAK = /([\r\n]+)(?=[^\S\r\n]*[=+\-@]|\t)/g;

/** The text of a cell: dangerous starts get a leading apostrophe, so Excel shows plain text. */
export function safeText(value: string): string {
  const clean = value.replace(UNSAFE_CHARS, '').replace(AFTER_BREAK, "$1'");
  return AT_START.test(clean) ? `'${clean}` : clean;
}

/** Every cell is quoted: commas, quotes and line breaks stay inside it. */
export function csvCell(value: string | null | undefined): string {
  return `"${safeText(value ?? '').replaceAll('"', '""')}"`;
}

export const csvLine = (cells: readonly (string | null | undefined)[]): string =>
  `${cells.map(csvCell).join(',')}\r\n`;

/** The first chunk: the BOM tells Excel the file is UTF-8. */
export const csvHeader = (names: readonly string[]): string => BOM + csvLine(names);
