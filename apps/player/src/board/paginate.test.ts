import { describe, expect, it } from 'vitest';
import { fixedCounts, paginate, pageSlice } from './paginate.js';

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
