import { describe, expect, it } from 'vitest';
import { instantToKyivWall, kyivWallToInstant, tickerActive } from './ticker-time.js';

describe('kyivWallToInstant / instantToKyivWall', () => {
  it('winter is UTC+2, summer UTC+3', () => {
    expect(kyivWallToInstant('2026-01-15T12:00')).toBe(Date.UTC(2026, 0, 15, 10, 0));
    expect(kyivWallToInstant('2026-07-15T12:00')).toBe(Date.UTC(2026, 6, 15, 9, 0));
    expect(instantToKyivWall(Date.UTC(2026, 6, 15, 9, 0))).toBe('2026-07-15T12:00');
  });
  it('spring forward: a non-existent wall time moves forward, never backwards', () => {
    // 2026-03-29: 03:00 -> 04:00 in Kyiv.
    const t = kyivWallToInstant('2026-03-29T03:30');
    expect(t).not.toBeNull();
    expect(instantToKyivWall(t!)).toBe('2026-03-29T04:30');
    expect(kyivWallToInstant('2026-03-29T02:59')).toBe(Date.UTC(2026, 2, 29, 0, 59));
    expect(kyivWallToInstant('2026-03-29T04:00')).toBe(Date.UTC(2026, 2, 29, 1, 0));
  });
  it('autumn back: an ambiguous wall time is the first occurrence', () => {
    // 2026-10-25: 04:00 -> 03:00; 03:30 happens twice, the first one is still UTC+3.
    expect(kyivWallToInstant('2026-10-25T03:30')).toBe(Date.UTC(2026, 9, 25, 0, 30));
    expect(kyivWallToInstant('2026-10-25T04:00')).toBe(Date.UTC(2026, 9, 25, 2, 0));
  });
  it('rejects malformed and impossible values', () => {
    for (const v of [
      '',
      '2026-02-30T10:00',
      '2026-13-01T10:00',
      '2026-01-01T24:00',
      '2026-01-01',
      'x',
    ])
      expect(kyivWallToInstant(v)).toBeNull();
  });
});

describe('tickerActive', () => {
  const from = '2026-01-15T10:00:00.000Z';
  const to = '2026-01-15T11:00:00.000Z';
  const at = (iso: string) => Date.parse(iso);
  it('refuses years before 2000', () => {
    expect(kyivWallToInstant('1999-12-31T23:59')).toBeNull();
    expect(kyivWallToInstant('0001-01-01T00:00')).toBeNull();
    expect(kyivWallToInstant('2000-01-01T00:00')).not.toBeNull();
  });
  it('no bounds = always', () => {
    expect(tickerActive({}, 0)).toBe(true);
  });
  it('start is inclusive, end is exclusive', () => {
    expect(tickerActive({ from, to }, at(from) - 1)).toBe(false);
    expect(tickerActive({ from, to }, at(from))).toBe(true);
    expect(tickerActive({ from, to }, at(to) - 1)).toBe(true);
    expect(tickerActive({ from, to }, at(to))).toBe(false);
  });
  it('one-sided windows and bad values', () => {
    expect(tickerActive({ from }, at(from) + 10 ** 9)).toBe(true);
    expect(tickerActive({ to }, at(to) - 10 ** 9)).toBe(true);
    expect(tickerActive({ to: 'garbage' }, 0)).toBe(true);
  });
});
