// P6.4 (ADR 0050): the arithmetic of an accrual. Whole kopiykas, a half rounds up, no float.
import { describe, expect, it } from 'vitest';
import { accrualAmountKop, BASE_MAX_KOP, rateText } from './partner-money.js';

describe('accrualAmountKop', () => {
  it.each([
    [100_00, 1250, 12_50], // 12.5 % of 100.00
    [100_00, 10_000, 100_00], // 100 %
    [100_00, 0, 0], // 0 %
    [1, 5000, 1], // 0.5 kop -> half rounds UP
    [1, 4999, 0], // just under a half
    [3, 3333, 1], // 0.9999 -> 1
    [1, 1, 0], // 0.0001
    [999, 5, 0], // 0.4995 -> 0
    [1001, 5, 1], // 0.5005 -> 1
    [10, 5000, 5],
    [7, 5000, 4], // 3.5 -> 4
    [BASE_MAX_KOP, 10_000, BASE_MAX_KOP],
    [BASE_MAX_KOP, 9999, 1_999_800_000],
  ])('%i kop at %i bp = %i', (base, rate, expected) => {
    expect(accrualAmountKop(base, rate)).toBe(expected);
  });

  it('is exact for the largest base and every rate (compared with bigint)', () => {
    for (const rate of [1, 49, 50, 51, 3333, 6667, 9999, 10_000]) {
      const exact = (BigInt(BASE_MAX_KOP) * BigInt(rate) + 5000n) / 10_000n;
      expect(BigInt(accrualAmountKop(BASE_MAX_KOP, rate))).toBe(exact);
    }
    for (const base of [1, 2, 3, 99, 12_345, 1_999_999_999]) {
      for (const rate of [1, 4999, 5000, 5001, 7777]) {
        const exact = (BigInt(base) * BigInt(rate) + 5000n) / 10_000n;
        expect(BigInt(accrualAmountKop(base, rate))).toBe(exact);
      }
    }
  });

  it('never exceeds the base and never goes below zero', () => {
    for (const base of [1, 17, 1000, BASE_MAX_KOP]) {
      for (const rate of [0, 1, 5000, 9999, 10_000]) {
        const amount = accrualAmountKop(base, rate);
        expect(amount).toBeGreaterThanOrEqual(0);
        expect(amount).toBeLessThanOrEqual(base);
      }
    }
  });

  it.each([
    [0, 100],
    [-1, 100],
    [1.5, 100],
    [BASE_MAX_KOP + 1, 100],
    [Number.NaN, 100],
    [Number.MAX_SAFE_INTEGER, 100],
    [100, -1],
    [100, 10_001],
    [100, 12.5],
    [100, Number.NaN],
  ])('refuses base %s and rate %s', (base, rate) => {
    expect(() => accrualAmountKop(base, rate)).toThrow(RangeError);
  });
});

describe('rateText', () => {
  it.each([
    [0, '0'],
    [1250, '12.5'],
    [10_000, '100'],
    [5, '0.05'],
    [1000, '10'],
  ])('%i bp is %s', (bp, text) => {
    expect(rateText(bp)).toBe(text);
  });
});
