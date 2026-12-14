import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { fixedCounts, paginate } from './paginate.js';

/**
 * Rows per page from the real layout. `areaRef` is the box the table must fit into; `measureRef`
 * is an invisible copy of the table with ALL rows (same width, same styles). Row heights are read
 * from the copy, so wrapped specialties and names are accounted for. Without layout (jsdom, first
 * paint) it falls back to `fallbackPerPage` rows.
 */
export function useFitPages(
  total: number,
  fallbackPerPage: number,
  areaRef: RefObject<HTMLElement | null>,
  measureRef: RefObject<HTMLTableElement | null>,
  deps: readonly unknown[],
  /** The admin's rows-per-page cap (R1.7); absent = pages are filled by height alone. */
  maxRows?: number,
): number[] {
  const [counts, setCounts] = useState<number[] | null>(null);
  const last = useRef('');

  useLayoutEffect(() => {
    const area = areaRef.current;
    const table = measureRef.current;
    // Every path that drops the measurement also forgets `last`: the same list measured again
    // later must be applied, not skipped as "unchanged".
    const reset = () => {
      last.current = '';
      setCounts(null);
    };
    if (!area || !table || total === 0) {
      reset();
      return;
    }
    const run = () => {
      const heads = table.tHead?.getBoundingClientRect().height ?? 0;
      const available = area.clientHeight - heads - 1; // 1 px of rounding safety
      const heights = [...table.tBodies[0]!.rows].map((r) => r.getBoundingClientRect().height);
      if (available <= 0 || heights.length !== total || heights.every((h) => h === 0)) {
        reset();
        return;
      }
      const next = paginate(heights, available, maxRows);
      const key = next.join(',');
      if (key !== last.current) {
        last.current = key;
        setCounts(next);
      }
    };
    run();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(run);
    ro.observe(area);
    ro.observe(table);
    return () => ro.disconnect();
  }, [areaRef, measureRef, total, maxRows, ...deps]);

  return counts && counts.reduce((s, c) => s + c, 0) === total
    ? counts
    : fixedCounts(total, fallbackPerPage);
}
