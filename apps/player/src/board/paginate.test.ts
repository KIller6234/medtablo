import { describe, expect, it } from 'vitest';
import {
  fixedCounts,
  nextPageStart,
  pageOfRow,
  pageStart,
  paginate,
  pageSlice,
} from './paginate.js';

const sum = (a: number[]) => a.reduce((s, x) => s + x, 0);

describe('paginate (rows by measured height)', () => {
  it('adds rows one by one until the next one does not fit', () => {
    expect(paginate([100, 100, 100, 100, 100], 250)).toEqual([2, 2, 1]);
    expect(paginate([100, 100, 100], 300)).toEqual([3]);
    expect(paginate([100, 100, 100], 299)).toEqual([2, 1]);
  });

  it('mixed heights: tall rows take more space, short rows pack tighter', () => {
    expect(paginate([200, 50, 50, 50, 200, 200], 400)).toEqual([4, 2]);
  });

  it('maxRows caps a page even when more would fit (R1.7); no cap = by height only', () => {
    expect(paginate([10, 10, 10, 10, 10], 1000, 3)).toEqual([3, 2]);
    expect(paginate([10, 10, 10, 10, 10], 1000)).toEqual([5]);
    expect(paginate([100, 100, 100, 100], 250, 3)).toEqual([2, 2]);
    expect(paginate([10, 10, 10], 1000, 0)).toEqual([1, 1, 1]);
  });

  it('an explicit 7 on a tall page gives 7 rows, not everything that fits (R1.7)', () => {
    const tall = Array.from({ length: 10 }, () => 50);
    expect(paginate(tall, 10_000)).toEqual([10]);
    expect(paginate(tall, 10_000, 7)).toEqual([7, 3]);
  });

  it('a row taller than the page still gets a page of its own (never dropped)', () => {
    expect(paginate([500, 100, 100], 300)).toEqual([1, 2]);
    expect(paginate([100, 900, 100], 300)).toEqual([1, 1, 1]);
  });

  it('stress data: every doctor lands on exactly one page, no page overflows', () => {
    // 4-line specialty, 4-word hyphenated name with a note, plus ordinary one-line rows
    const heights = [310, 150, 150, 310, 150, 150, 150, 310, 150, 150, 150, 150, 310];
    const available = 700;
    const counts = paginate(heights, available);
    expect(sum(counts)).toBe(heights.length);
    let at = 0;
    for (const c of counts) {
      expect(c).toBeGreaterThanOrEqual(1);
      const h = sum(heights.slice(at, at + c));
      if (c > 1) expect(h).toBeLessThanOrEqual(available);
      at += c;
    }
  });

  it('no rows -> no pages; unusable height -> one row per page', () => {
    expect(paginate([], 500)).toEqual([]);
    expect(paginate([10, 10], 0)).toEqual([1, 1]);
  });
});

describe('pageSlice / fixedCounts', () => {
  const items = ['a', 'b', 'c', 'd', 'e'];
  it('slices by counts and wraps the page number', () => {
    const counts = [2, 2, 1];
    expect(pageSlice(items, counts, 0)).toEqual(['a', 'b']);
    expect(pageSlice(items, counts, 2)).toEqual(['e']);
    expect(pageSlice(items, counts, 3)).toEqual(['a', 'b']);
    expect(pageSlice(items, counts, -1)).toEqual(['e']);
  });
  it('reaches every item over a full cycle', () => {
    const counts = paginate([3, 3, 3, 3, 3], 7);
    const seen = counts.flatMap((_, p) => pageSlice(items, counts, p));
    expect(seen).toEqual(items);
  });
  it('fixedCounts is the fallback before the first measurement', () => {
    expect(fixedCounts(13, 7)).toEqual([7, 6]);
    expect(fixedCounts(0, 7)).toEqual([]);
    expect(fixedCounts(3, 7)).toEqual([3]);
  });
});

describe('anchoring a page to its first row (a re-fit must not move the reader)', () => {
  it('pageStart / pageOfRow are inverse on page starts and clamp out-of-range input', () => {
    const counts = [3, 3, 2];
    expect([0, 1, 2].map((p) => pageStart(counts, p))).toEqual([0, 3, 6]);
    expect([0, 1, 2, 3, 4, 5, 6, 7].map((r) => pageOfRow(counts, r))).toEqual([
      0, 0, 0, 1, 1, 1, 2, 2,
    ]);
    expect(pageOfRow(counts, 99)).toBe(2);
    expect(pageOfRow(counts, -4)).toBe(0);
    expect(pageOfRow([], 5)).toBe(0);
    expect(pageStart([], 3)).toBe(0);
  });
  it('after a re-fit the page that holds the old first row is chosen', () => {
    // 8 rows, the second page started at row 3; a longer language gives pages of 2.
    const before = [3, 3, 2];
    const anchor = pageStart(before, 1);
    const after = [2, 2, 2, 2];
    expect(pageSlice([0, 1, 2, 3, 4, 5, 6, 7], after, pageOfRow(after, anchor))[0]).toBe(2);
    expect(pageSlice([0, 1, 2, 3, 4, 5, 6, 7], after, pageOfRow(after, anchor))).toContain(anchor);
  });
  it('nextPageStart advances one page and wraps to the first row', () => {
    const counts = [3, 3, 2];
    expect(nextPageStart(counts, 0)).toBe(3);
    expect(nextPageStart(counts, 4)).toBe(6);
    expect(nextPageStart(counts, 7)).toBe(0);
    expect(nextPageStart([5], 0)).toBe(0);
  });
});
