/**
 * Pages of the day grid of a university when there are many bells and long words (ADR 0056). A cell is as wide
 * as its bell column, so with 12 bells a word like "Електромагнетизм" would break into three pieces. The columns are
 * then shown in parts (the left half of the day, then the right half), and the row pages go through each part.
 */

/** A part of the bell columns: the column indexes `from` (included) to `to` (excluded). */
export interface ColumnPart {
  from: number;
  to: number;
}

const MIN_COLUMNS = 4;
const MAX_COLUMNS = 14;
/** The part of the width a bell columns share: the page minus the padding and the column of the group names. */
const ROOM_CQW = 84;
/** The size of the cell text in cqw, its padding and the width of a letter in em (capitals are wider). */
const FONT_CQW = 1.8;
const PADDING_CQW = 2.1;
const LETTER_EM = 0.62;
const LETTER_EM_UPPER = 0.74;
/** Words longer than this are measured as this long: nobody can fit them, hyphens do the rest. */
const WORD_CAP = 22;
const WORD_FLOOR = 6;

/** The longest word (letters between spaces and hyphens) of the texts. */
export function longestWord(texts: readonly string[]): number {
  let longest = 0;
  for (const text of texts) {
    for (const word of text.split(/[\s\-‐‑–—/]+/)) longest = Math.max(longest, [...word].length);
  }
  return longest;
}

/**
 * How many bell columns a page may hold so that the longest word breaks into two pieces at most: the half of the
 * word has to fit the cell. `large` = large letters (x1.25, capitals).
 */
export function maxColumns(longestWordLetters: number, large: boolean): number {
  const word = Math.min(WORD_CAP, Math.max(WORD_FLOOR, longestWordLetters));
  const k = large ? 1.25 : 1;
  const em = large ? LETTER_EM_UPPER : LETTER_EM;
  const need = (word * em * FONT_CQW * k) / 2 + PADDING_CQW;
  return Math.min(MAX_COLUMNS, Math.max(MIN_COLUMNS, Math.floor(ROOM_CQW / need)));
}

/**
 * Splits `total` columns into parts of at most `max` columns, as even as the pairs allow: a part never cuts a pair
 * (`cells`: the index of the first column and the span of each cell). With a pair longer than a part the part grows.
 */
export function columnParts(
  total: number,
  cells: readonly { index: number; span: number }[],
  max: number,
): ColumnPart[] {
  if (total <= 0) return [];
  const cap = Math.max(1, Math.floor(max));
  if (total <= cap) return [{ from: 0, to: total }];
  const blocked = new Set<number>();
  for (const c of cells) for (let b = c.index + 1; b < c.index + c.span; b++) blocked.add(b);
  const wanted = Math.ceil(total / cap);
  const even = Math.ceil(total / wanted);
  const parts: ColumnPart[] = [];
  let from = 0;
  while (total - from > cap) {
    let to = -1;
    // The farthest free border within the even share, else within the cap, else the nearest one beyond.
    for (const limit of [even, cap]) {
      for (let b = Math.min(from + limit, total - 1); b > from; b--) {
        if (!blocked.has(b)) {
          to = b;
          break;
        }
      }
      if (to > from) break;
    }
    if (to <= from) {
      to = from + 1;
      while (to < total && blocked.has(to)) to++;
    }
    parts.push({ from, to });
    from = to;
  }
  parts.push({ from, to: total });
  return parts;
}

/** One page of the grid: the rows `from`..`from + count` of the list, in the column part `part` of `parts`. */
export interface GridPage {
  from: number;
  count: number;
  part: number;
  parts: number;
}

/**
 * The pages in the order of showing: for every page of rows each part of its corpus, one after another.
 * `rowCounts` are the pages of rows (they never cross a corpus), `corpOf[i]` the corpus of row `i`,
 * `partsOf(corp)` how many column parts the corpus has.
 */
export function gridPages(
  rowCounts: readonly number[],
  corpOf: readonly number[],
  partsOf: (corp: number) => number,
): GridPage[] {
  const pages: GridPage[] = [];
  let from = 0;
  for (const count of rowCounts) {
    const parts = Math.max(1, partsOf(corpOf[from] ?? 0));
    for (let part = 0; part < parts; part++) pages.push({ from, count, part, parts });
    from += count;
  }
  return pages;
}
