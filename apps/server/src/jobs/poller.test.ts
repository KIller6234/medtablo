import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backoffMs, createLoop } from './poller.js';

describe('backoffMs: 30 s -> 60 -> 120 -> 240 -> 5 min cap', () => {
  it.each([
    [0, 30_000],
    [1, 30_000],
    [2, 60_000],
    [3, 120_000],
    [4, 240_000],
    [5, 300_000],
    [6, 300_000],
    [500, 300_000],
  ])('%s errors in a row -> %s ms', (n, ms) => {
    expect(backoffMs(n)).toBe(ms);
  });
  it('handles junk without NaN', () => {
    expect(backoffMs(-3)).toBe(30_000);
    expect(backoffMs(Number.NaN)).toBe(30_000);
  });
});

describe('createLoop', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('runs, then waits the delay the run returned, never overlapping', async () => {
    let active = 0;
    let maxActive = 0;
    const times: number[] = [];
    const loop = createLoop({
      firstDelayMs: 0,
      run: async () => {
        times.push(Date.now());
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise((r) => setTimeout(r, 5_000));
        active--;
        return 30_000;
      },
    });
    loop.start();
    await vi.advanceTimersByTimeAsync(200_000);
    await loop.stop();
    expect(maxActive).toBe(1);
    // every start is >= 30 s (the run's own delay) after the previous run FINISHED
    for (let i = 1; i < times.length; i++) {
      expect(times[i]! - times[i - 1]!).toBeGreaterThanOrEqual(35_000);
    }
    expect(times.length).toBeGreaterThan(3);
  });

  it('a run that throws does not kill the loop (it retries after the crash delay)', async () => {
    const onCrash = vi.fn();
    let n = 0;
    const loop = createLoop({
      firstDelayMs: 0,
      crashDelayMs: 60_000,
      onCrash,
      run: async () => {
        n++;
        if (n === 1) throw new Error('boom');
        return 30_000;
      },
    });
    loop.start();
    await vi.advanceTimersByTimeAsync(10);
    expect(n).toBe(1);
    expect(onCrash).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(59_000);
    expect(n).toBe(1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(n).toBe(2);
    await loop.stop();
  });

  it('stop() prevents further runs and waits for the one in flight', async () => {
    let finished = false;
    let runs = 0;
    const loop = createLoop({
      firstDelayMs: 0,
      run: async () => {
        runs++;
        await new Promise((r) => setTimeout(r, 1_000));
        finished = true;
        return 30_000;
      },
    });
    loop.start();
    await vi.advanceTimersByTimeAsync(10);
    const stopped = loop.stop();
    await vi.advanceTimersByTimeAsync(1_500);
    await stopped;
    expect(finished).toBe(true);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(runs).toBe(1);
  });

  it('a delay below the floor is raised (a bug cannot make it poll faster)', async () => {
    let runs = 0;
    const loop = createLoop({
      firstDelayMs: 0,
      minDelayMs: 1_000,
      run: async () => {
        runs++;
        return 0;
      },
    });
    loop.start();
    await vi.advanceTimersByTimeAsync(5_500);
    await loop.stop();
    expect(runs).toBeLessThanOrEqual(6);
  });

  it('start() twice does not start two loops', async () => {
    let runs = 0;
    const loop = createLoop({ firstDelayMs: 0, run: async () => (runs++, 30_000) });
    loop.start();
    loop.start();
    await vi.advanceTimersByTimeAsync(10);
    await loop.stop();
    expect(runs).toBe(1);
  });
});
