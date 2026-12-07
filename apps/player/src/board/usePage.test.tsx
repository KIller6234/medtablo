// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePage } from './usePage.js';

beforeEach(() => vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] }));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const tick = (s: number) => act(() => void vi.advanceTimersByTime(s * 1000));

describe('usePage', () => {
  it('turns a page every `seconds` and wraps to the first', () => {
    const { result } = renderHook(({ c }) => usePage(10, c), { initialProps: { c: [3, 3, 2] } });
    expect(result.current).toBe(0);
    tick(10);
    expect(result.current).toBe(1);
    tick(10);
    expect(result.current).toBe(2);
    tick(10);
    expect(result.current).toBe(0);
  });

  it('a single page never turns', () => {
    const { result } = renderHook(() => usePage(10, [5]));
    tick(60);
    expect(result.current).toBe(0);
  });

  it('a re-fit (language switch) keeps the first row of the page on screen', () => {
    const { result, rerender } = renderHook(({ c }) => usePage(10, c), {
      initialProps: { c: [3, 3, 2] },
    });
    tick(10); // page 2 starts at row 3
    expect(result.current).toBe(1);
    rerender({ c: [2, 2, 2, 2] }); // longer texts: pages of 2 rows
    expect(result.current).toBe(1); // rows 2-3 contain row 3
    tick(10);
    expect(result.current).toBe(2); // the cycle goes on from there
  });

  it('keeps the position when the counts are only a new array of the same pages', () => {
    const { result, rerender } = renderHook(({ c }) => usePage(10, c), {
      initialProps: { c: [3, 3, 2] },
    });
    tick(20);
    rerender({ c: [3, 3, 2] });
    expect(result.current).toBe(2);
  });

  it('does not stand still after the page count dropped to one and grew back', () => {
    const { result, rerender } = renderHook(({ c }) => usePage(10, c), {
      initialProps: { c: [3, 3, 2] },
    });
    tick(10);
    rerender({ c: [8] });
    expect(result.current).toBe(0);
    rerender({ c: [3, 3, 2] });
    tick(10);
    expect(result.current).toBe(1);
  });

  it('keeps the ROW, not the page number: a re-fit to many small pages lands on the page of that row', () => {
    const { result, rerender } = renderHook(({ c }) => usePage(10, c), {
      initialProps: { c: [3, 3, 2] },
    });
    tick(10); // page index 1, first row 3
    expect(result.current).toBe(1);
    rerender({ c: [1, 1, 1, 1, 1, 1, 1, 1] }); // row 3 is page 3, not page 1
    expect(result.current).toBe(3);
    tick(10);
    expect(result.current).toBe(4);
  });

  it('keeps the ROW the other way round: a re-fit to few big pages', () => {
    const { result, rerender } = renderHook(({ c }) => usePage(10, c), {
      initialProps: { c: [1, 1, 1, 1, 1, 1, 1, 1] },
    });
    tick(50); // page 5, first row 5
    expect(result.current).toBe(5);
    rerender({ c: [3, 3, 2] }); // row 5 is on page 1 (rows 3-5)
    expect(result.current).toBe(1);
    rerender({ c: [4, 4] }); // the anchor is still row 5: rows 4-7
    expect(result.current).toBe(1);
  });

  it('uneven pages: the page is found from the row starts, not by dividing', () => {
    const { result, rerender } = renderHook(({ c }) => usePage(10, c), {
      initialProps: { c: [2, 2, 2, 2] },
    });
    tick(30); // page 3, first row 6
    expect(result.current).toBe(3);
    rerender({ c: [4, 1, 1, 1, 1] }); // row 6 is page 3 (starts 0,4,5,6,7)
    expect(result.current).toBe(3);
    tick(10);
    expect(result.current).toBe(4);
    tick(10);
    expect(result.current).toBe(0);
  });
});
