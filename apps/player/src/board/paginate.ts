/**
 * Splits rows into pages by their measured heights: rows are added one by one until the next one
 * does not fit `available`; the rest moves to the next page. A page always holds at least one row,
 * so a row taller than the page is shown alone instead of being dropped.
 * `maxRows` (the admin's "rows per page", R1.7) caps a page; rows that do not fit still move on.
 * Returns the number of rows on each page (empty for no rows).
 */
export function paginate(
  heights: readonly number[],
  available: number,
  maxRows = Number.POSITIVE_INFINITY,
): number[] {
  const cap = Math.max(1, maxRows);
  const counts: number[] = [];
  let used = 0;
  let count = 0;
  for (const h of heights) {
    if (count > 0 && (count >= cap || used + h > available)) {
      counts.push(count);
      used = 0;
      count = 0;
    }
    used += h;
    count += 1;
  }
  if (count > 0) counts.push(count);
  return counts;
}

/** Fixed page size: used until the first measurement (and where there is no layout, e.g. tests). */
export function fixedCounts(total: number, perPage: number): number[] {
  const per = Math.max(1, perPage);
  const counts: number[] = [];
  for (let left = total; left > 0; left -= per) counts.push(Math.min(per, left));
  return counts;
}

/** Rows of one page; the page number wraps around, so a counter can just keep growing. */
export function pageSlice<T>(items: readonly T[], counts: readonly number[], page: number): T[] {
  if (counts.length === 0) return [];
  const p = ((page % counts.length) + counts.length) % counts.length;
  const start = counts.slice(0, p).reduce((s, c) => s + c, 0);
  return items.slice(start, start + (counts[p] ?? 0));
}

/** Index of the first row of `page` (0 for an empty list; the page is clamped into range). */
export function pageStart(counts: readonly number[], page: number): number {
  const p = Math.min(Math.max(0, page), Math.max(0, counts.length - 1));
  return counts.slice(0, p).reduce((s, c) => s + c, 0);
}

/** The page that holds `row` (clamped: a row beyond the end is on the last page). */
export function pageOfRow(counts: readonly number[], row: number): number {
  let start = 0;
  for (let p = 0; p < counts.length; p++) {
    start += counts[p] ?? 0;
    if (row < start) return p;
  }
  return Math.max(0, counts.length - 1);
}

/** First row of the page after the one holding `row`; the last page wraps to row 0. */
export function nextPageStart(counts: readonly number[], row: number): number {
  if (counts.length <= 1) return 0;
  return pageStart(counts, (pageOfRow(counts, row) + 1) % counts.length);
}
