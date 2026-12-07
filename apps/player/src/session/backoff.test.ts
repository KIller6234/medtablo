import { describe, expect, it } from 'vitest';
import { reconnectDelayMs, retryDelayMs, throttledDelayMs } from './backoff.js';

describe('reconnectDelayMs (ADR 0012 section 4)', () => {
  it('the first retry is spread over 1-5 s (herd after a restart)', () => {
    expect(reconnectDelayMs(0, () => 0)).toBe(1_000);
    expect(reconnectDelayMs(0, () => 0.999999)).toBeLessThan(5_000);
    expect(reconnectDelayMs(0, () => 0.5)).toBe(3_000);
  });

  it('full jitter: uniform in [1 s, min(60 s, 2^n s)]', () => {
    for (let n = 1; n < 12; n++) {
      const cap = Math.min(60_000, 1_000 * 2 ** n);
      expect(reconnectDelayMs(n, () => 0)).toBe(1_000);
      expect(reconnectDelayMs(n, () => 0.999999)).toBeLessThanOrEqual(cap);
      expect(reconnectDelayMs(n, () => 0.999999)).toBeGreaterThan(cap * 0.99);
    }
  });

  it('never exceeds 60 s, also for absurd attempt numbers', () => {
    expect(reconnectDelayMs(10_000, () => 0.9999999)).toBeLessThanOrEqual(60_000);
  });

  it('different random values give different delays (not a fixed ladder)', () => {
    const set = new Set([0.1, 0.4, 0.7, 0.95].map((r) => reconnectDelayMs(5, () => r)));
    expect(set.size).toBe(4);
  });
});

describe('throttledDelayMs (4429 / 429)', () => {
  it('without Retry-After: 60 s plus jitter up to 100% (60-120 s), so a herd spreads', () => {
    expect(throttledDelayMs(null, () => 0)).toBe(60_000);
    expect(throttledDelayMs(null, () => 0.5)).toBe(90_000);
    expect(throttledDelayMs(null, () => 0.999999)).toBeLessThan(120_000);
  });
  it('Retry-After is a floor: jitter adds 0-25% on top, the base is capped at 5 min', () => {
    expect(throttledDelayMs(120, () => 0)).toBe(120_000);
    expect(throttledDelayMs(120, () => 0.999999)).toBeLessThanOrEqual(150_000);
    expect(throttledDelayMs(120, () => 0.999999)).toBeGreaterThan(149_000);
    expect(throttledDelayMs(99_999, () => 0)).toBe(300_000);
    expect(throttledDelayMs(99_999, () => 1)).toBe(375_000);
  });
});

describe('retryDelayMs (failed state fetch)', () => {
  it('5 s doubling to 60 s with jitter between half and the full step', () => {
    expect(retryDelayMs(0, () => 0)).toBe(2_500);
    expect(retryDelayMs(0, () => 1)).toBe(5_000);
    expect(retryDelayMs(20, () => 1)).toBe(60_000);
  });
});
