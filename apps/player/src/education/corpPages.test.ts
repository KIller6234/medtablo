import { describe, expect, it } from 'vitest';
import { splitByCorp } from './corpPages.js';

describe('splitByCorp', () => {
  it('leaves the pages alone when everything is one corpus', () => {
    expect(splitByCorp([3, 2], [0, 0, 0, 0, 0])).toEqual([3, 2]);
  });
  it('cuts a page at the border of two corpuses, never merging', () => {
    // Pages 3 + 3 over corpuses 0,0,1,1,1,1: the first page is cut after two rows.
    expect(splitByCorp([3, 3], [0, 0, 1, 1, 1, 1])).toEqual([2, 1, 3]);
    expect(splitByCorp([6], [0, 1, 2, 2, 3, 3])).toEqual([1, 1, 2, 2]);
  });
  it('keeps the total and handles nothing', () => {
    const counts = splitByCorp([4, 4, 2], [0, 0, 0, 1, 1, 1, 1, 2, 2, 2]);
    expect(counts.reduce((a, b) => a + b, 0)).toBe(10);
    expect(splitByCorp([], [])).toEqual([]);
  });
  it('a corpus list shorter than the rows counts the rest as the last corpus (no crash)', () => {
    expect(splitByCorp([3], [0, 1])).toEqual([1, 2]);
  });
});
