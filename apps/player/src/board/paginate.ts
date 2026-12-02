/**
 * Splits rows into pages by their measured heights: rows are added one by one until the next one
 * does not fit `available`; the rest moves to the next page. A page always holds at least one row,
 * so a row taller than the page is shown alone instead of being dropped.
 * Returns the number of rows on each page (empty for no rows).
 */
export function paginate(heights: readonly number[], available: number): number[] {
  const counts: number[] = [];
  let used = 0;
  let count = 0;
  for (const h of heights) {
    if (count > 0 && used + h > available) {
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
