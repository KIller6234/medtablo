import { describe, expect, it } from 'vitest';
import { createRequestBudget } from './budget.js';

describe('request budget (never more than max per rolling window)', () => {
  it('allows max requests then refuses until the oldest leaves the window', () => {
    let t = 1_000_000;
    const b = createRequestBudget({ max: 8, windowMs: 60_000, now: () => t });
    for (let i = 0; i < 8; i++) expect(b.tryTake()).toBe(true);
    expect(b.tryTake()).toBe(false);
    expect(b.retryAfterMs()).toBe(60_000);
    t += 59_999;
    expect(b.tryTake()).toBe(false);
    t += 2;
    expect(b.tryTake()).toBe(true); // the first 8 all expired together
  });

  it('a reserve keeps slots for the priority caller', () => {
    const b = createRequestBudget({ max: 8, windowMs: 60_000, now: () => 5 });
    for (let i = 0; i < 6; i++) expect(b.tryTake({ reserve: 2 })).toBe(true);
    expect(b.tryTake({ reserve: 2 })).toBe(false);
    expect(b.tryTake()).toBe(true);
    expect(b.tryTake()).toBe(true);
    expect(b.tryTake()).toBe(false);
  });

  it('hammering it for an hour never exceeds max in ANY 60 s window', () => {
    let t = 0;
    const log: number[] = [];
    const b = createRequestBudget({ max: 8, windowMs: 60_000, now: () => t });
    for (; t < 3_600_000; t += 137) if (b.tryTake()) log.push(t);
    for (let i = 0; i < log.length; i++) {
      const inWindow = log.filter((x) => x >= log[i]! && x < log[i]! + 60_000).length;
      expect(inWindow).toBeLessThanOrEqual(8);
    }
  });
});
