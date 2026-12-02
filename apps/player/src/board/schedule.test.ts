import { describe, expect, it } from 'vitest';
import { dateText, dayIndex, pageCount, pageRows, timeText, todayColumn } from './schedule.js';

describe('dayIndex / todayColumn (Europe/Kyiv)', () => {
  it('Monday..Sunday map to 0..6', () => {
    // 2026-01-05 is a Monday
    for (let i = 0; i < 7; i++) {
      expect(dayIndex(new Date(Date.UTC(2026, 0, 5 + i, 9, 0)))).toBe(i);
    }
  });
  it('uses the clinic zone, not the device one: 23:30 UTC Sunday is already Monday in Kyiv', () => {
    expect(dayIndex(new Date('2026-01-11T23:30:00Z'))).toBe(0);
    expect(dayIndex(new Date('2026-01-12T21:30:00Z'))).toBe(0); // 23:30 Kyiv Monday (UTC+2)
    expect(dayIndex(new Date('2026-07-12T21:30:00Z'))).toBe(0); // 00:30 Monday, summer (UTC+3)
  });
  it('highlights Mon-Fri only', () => {
    expect(todayColumn(new Date('2026-01-09T10:00:00Z'))).toBe(4);
    expect(todayColumn(new Date('2026-01-10T10:00:00Z'))).toBeNull();
    expect(todayColumn(new Date('2026-01-11T10:00:00Z'))).toBeNull();
  });
});

describe('paging', () => {
  const items = Array.from({ length: 13 }, (_, i) => i);
  it('counts pages (at least one)', () => {
    expect(pageCount(0, 7)).toBe(1);
    expect(pageCount(7, 7)).toBe(1);
    expect(pageCount(8, 7)).toBe(2);
    expect(pageCount(13, 0)).toBe(13);
  });
  it('slices and wraps around', () => {
    expect(pageRows(items, 0, 7)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(pageRows(items, 1, 7)).toEqual([7, 8, 9, 10, 11, 12]);
    expect(pageRows(items, 2, 7)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(pageRows(items, -1, 7)).toEqual([7, 8, 9, 10, 11, 12]);
    expect(pageRows([], 5, 7)).toEqual([]);
  });
});

describe('clock text', () => {
  it('formats 24 h time and a Ukrainian date in Kyiv', () => {
    const d = new Date('2026-01-05T07:05:00Z');
    expect(timeText(d)).toBe('09:05');
    expect(dateText(d)).toMatch(/понеділок/);
    expect(dateText(d)).toMatch(/5 січня/);
  });
});
