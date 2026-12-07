import { describe, expect, it } from 'vitest';
import { UPSTREAM_BUDGET_PER_MINUTE, createRequestBudget } from './budget.js';

describe('request budget (never more than max per rolling window)', () => {
  it('the default is 2 per minute (ADR 0015)', () => {
    expect(UPSTREAM_BUDGET_PER_MINUTE).toBe(2);
    const b = createRequestBudget({ now: () => 1 });
    expect([b.tryTake(), b.tryTake(), b.tryTake()]).toEqual([true, true, false]);
  });

  it('allows max requests then refuses until the oldest leaves the window', () => {
    let t = 1_000_000;
    const b = createRequestBudget({ max: 2, windowMs: 60_000, now: () => t });
    expect(b.tryTake()).toBe(true);
    t += 30_000;
    expect(b.tryTake()).toBe(true);
    expect(b.tryTake()).toBe(false);
    expect(b.used()).toBe(2);
    expect(b.retryAfterMs()).toBe(30_000);
    t += 29_999;
    expect(b.tryTake()).toBe(false);
    t += 2; // the first one is out, the second is still in
    expect(b.tryTake()).toBe(true);
    expect(b.tryTake()).toBe(false);
  });

  it('a refused take records nothing', () => {
    let t = 0;
    const b = createRequestBudget({ max: 1, windowMs: 60_000, now: () => t });
    expect(b.tryTake()).toBe(true);
    for (let i = 0; i < 10; i++) expect(b.tryTake()).toBe(false);
    t = 60_001;
    expect(b.tryTake()).toBe(true);
  });

  it.each([1, 2, 6])('hammering it for an hour never exceeds %i in ANY 60 s window', (max) => {
    let t = 0;
    const log: number[] = [];
    const b = createRequestBudget({ max, windowMs: 60_000, now: () => t });
    for (; t < 3_600_000; t += 137) if (b.tryTake()) log.push(t);
    for (let i = 0; i < log.length; i++) {
      const inWindow = log.filter((x) => x >= log[i]! && x < log[i]! + 60_000).length;
      expect(inWindow).toBeLessThanOrEqual(max);
    }
  });
});
