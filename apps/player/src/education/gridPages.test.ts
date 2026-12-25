import { describe, expect, it } from 'vitest';
import { columnParts, gridPages, longestWord, maxColumns } from './gridPages.js';

describe('longestWord', () => {
  it('counts letters between spaces and hyphens', () => {
    expect(longestWord(['Електромагнетизм 3', 'Христофоровська-Ґжицька О. В.'])).toBe(16);
    expect(longestWord([])).toBe(0);
    expect(longestWord([''])).toBe(0);
  });
});

describe('maxColumns', () => {
  it('lets short words keep many columns and long words fewer', () => {
    expect(maxColumns(6, false)).toBeGreaterThan(maxColumns(16, false));
    expect(maxColumns(16, false)).toBeGreaterThanOrEqual(6);
    expect(maxColumns(16, false)).toBeLessThan(8);
  });
  it('gives large letters (capitals) fewer columns', () => {
    expect(maxColumns(16, true)).toBeLessThan(maxColumns(16, false));
  });
  it('stays between 4 and 14 whatever the word', () => {
    expect(maxColumns(0, false)).toBeLessThanOrEqual(14);
    expect(maxColumns(500, true)).toBe(4);
  });
});

describe('columnParts', () => {
  it('is one part when everything fits, none without columns', () => {
    expect(columnParts(6, [], 8)).toEqual([{ from: 0, to: 6 }]);
    expect(columnParts(0, [], 8)).toEqual([]);
  });
  it('splits evenly', () => {
    expect(columnParts(12, [], 8)).toEqual([
      { from: 0, to: 6 },
      { from: 6, to: 12 },
    ]);
    expect(columnParts(14, [], 5)).toEqual([
      { from: 0, to: 5 },
      { from: 5, to: 10 },
      { from: 10, to: 14 },
    ]);
  });
  it('never cuts a pair', () => {
    // A pair on columns 5-6 sits on the border of 12 columns split in half.
    const parts = columnParts(12, [{ index: 5, span: 2 }], 8);
    expect(parts).toEqual([
      { from: 0, to: 5 },
      { from: 5, to: 12 },
    ]);
    for (const p of parts) expect(p.to - p.from).toBeLessThanOrEqual(8);
  });
  it('covers every column exactly once', () => {
    const parts = columnParts(
      13,
      [
        { index: 3, span: 4 },
        { index: 8, span: 2 },
      ],
      6,
    );
    expect(parts[0]!.from).toBe(0);
    expect(parts.at(-1)!.to).toBe(13);
    for (let i = 1; i < parts.length; i++) expect(parts[i]!.from).toBe(parts[i - 1]!.to);
  });
  it('grows a part rather than cut a pair that is longer than the part', () => {
    const parts = columnParts(10, [{ index: 0, span: 4 }], 2);
    expect(parts[0]).toEqual({ from: 0, to: 4 });
  });
});

describe('gridPages', () => {
  it('shows every part of a page of rows before the next rows', () => {
    const pages = gridPages([2, 1], [0, 0, 1], (c) => (c === 0 ? 2 : 1));
    expect(pages).toEqual([
      { from: 0, count: 2, part: 0, parts: 2 },
      { from: 0, count: 2, part: 1, parts: 2 },
      { from: 2, count: 1, part: 0, parts: 1 },
    ]);
  });
  it('is empty without rows', () => {
    expect(gridPages([], [], () => 1)).toEqual([]);
  });
});
