import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { fixedCounts, paginate } from '../board/paginate.js';

/**
 * Rows (or list items) per page from the real layout, for the lists of the sector boards. `areaRef` is the box
 * the page must fit into; `measureRef` is an invisible copy of the list or table with ALL rows (same width,
 * same styles). Row heights are read from the copy, so wrapped names are accounted for. Without layout (jsdom,
 * first paint) it falls back to `fallbackPerPage` rows.
 */
export function useFitRows(
  total: number,
  fallbackPerPage: number,
  areaRef: RefObject<HTMLElement | null>,
  measureRef: RefObject<HTMLElement | null>,
  rowSelector: string,
  deps: readonly unknown[],
  /** The admin's rows-per-page cap; absent = pages are filled by height alone. */
  maxRows?: number,
): number[] {
  const [counts, setCounts] = useState<number[] | null>(null);
  const last = useRef('');
  useLayoutEffect(() => {
    const area = areaRef.current;
    const copy = measureRef.current;
    const reset = () => {
      last.current = '';
      setCounts(null);
    };
    if (!area || !copy || total === 0) {
      reset();
      return;
    }
    const run = () => {
      // The copy is as wide as the area, so it wraps text exactly like the visible list.
      copy.style.width = `${area.clientWidth}px`;
      const head = copy.querySelector('thead')?.getBoundingClientRect().height ?? 0;
      const style = getComputedStyle(copy);
      // A list has a gap between items, a table a vertical border spacing: both belong to a row's height.
      const gap =
        parseFloat(style.rowGap) || parseFloat(style.borderSpacing.split(' ').pop() ?? '') || 0;
      const rows = [...copy.querySelectorAll<HTMLElement>(rowSelector)];
      const heights = rows.map((r) => r.getBoundingClientRect().height + gap);
      // A table with a head also has the spacing above the head and between the head and the first row.
      const around = head > 0 && copy.tagName === 'TABLE' ? 2 * gap : 0;
      const available = area.clientHeight - head - around - 1;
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
    ro.observe(copy);
    return () => ro.disconnect();
  }, [areaRef, measureRef, total, rowSelector, maxRows, ...deps]);
  return counts && counts.reduce((s, c) => s + c, 0) === total
    ? counts
    : fixedCounts(total, fallbackPerPage);
}
