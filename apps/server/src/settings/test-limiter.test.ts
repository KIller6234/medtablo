import { describe, expect, it } from 'vitest';
import { createTestLimiter } from './test-limiter.js';

describe('test-mode start limiter', () => {
  it('needs 30 s between starts, at most 3 a minute and 20 an hour', () => {
    const l = createTestLimiter();
    const o = 'org';
    const T = 1_000_000;
    expect(l.check(o, T)).toEqual({ ok: true });
    l.record(o, T);
    expect(l.check(o, T + 10_000)).toEqual({ ok: false, retryAfterSec: 20 });
    expect(l.check(o, T + 30_000).ok).toBe(true);
    l.record(o, T + 30_000);
    expect(l.check(o, T + 60_000).ok).toBe(true);
  });

  it('3 a minute holds even when the gaps were bypassed', () => {
    const l = createTestLimiter();
    for (const dt of [0, 1, 2]) l.record('o', dt);
    expect(l.check('o', 40_000)).toMatchObject({ ok: false });
    expect(l.check('o', 60_003).ok).toBe(true);
  });

  it('20 an hour', () => {
    const l = createTestLimiter();
    let t = 0;
    for (let i = 0; i < 20; i++) {
      expect(l.check('o', t).ok, String(i)).toBe(true);
      l.record('o', t);
      t += 100_000; // under 3 a minute, over 30 s
    }
    const r = l.check('o', t);
    expect(r.ok).toBe(false);
    expect(l.check('other', t).ok).toBe(true);
    expect(l.check('o', 3_600_001 + 100_000).ok).toBe(true);
  });

  it('forgets an organization whose calls are all old (no unbounded keys)', () => {
    const l = createTestLimiter();
    l.record('a', 0);
    l.record('b', 0);
    l.check('a', 4_000_000);
    expect(l.size()).toBe(1);
  });

  it('reset empties it', () => {
    const l = createTestLimiter();
    l.record('a', 0);
    l.reset();
    expect(l.size()).toBe(0);
  });
});
