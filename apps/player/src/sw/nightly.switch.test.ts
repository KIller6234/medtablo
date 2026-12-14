import { afterEach, describe, expect, it, vi } from 'vitest';
import { setClockOffset } from '../serverClock.js';
import {
  browserNightlyDeps,
  kyivSeconds,
  scheduleNightlyReload,
  stableRandom,
  type NightlyDeps,
} from './nightly.js';
import { isNightReloadOn, reportNightReload } from './quiet.js';

afterEach(() => {
  reportNightReload(undefined);
  setClockOffset(0);
  vi.useRealTimers();
});

function harness(over: Partial<NightlyDeps> = {}) {
  const timers: { fn: () => void; ms: number }[] = [];
  const reload = vi.fn();
  const d: NightlyDeps = {
    now: () => Date.UTC(2026, 0, 7, 1, 30), // 03:30 Kyiv
    deviceNow: () => Date.UTC(2026, 0, 7, 1, 30),
    random: () => 0.5,
    quiet: () => true,
    online: () => true,
    reload,
    lastReloadAt: () => null,
    markReload: () => undefined,
    setTimeout: (fn, ms) => {
      const t = { fn, ms };
      timers.push(t);
      return () => timers.splice(timers.indexOf(t), 1);
    },
    ...over,
  };
  return { d, timers, reload };
}

describe('the admin switch of the nightly reload (R1.8b)', () => {
  it('on by default, off only for an explicit false from the state', () => {
    expect(isNightReloadOn()).toBe(true);
    reportNightReload(false);
    expect(isNightReloadOn()).toBe(false);
    reportNightReload(undefined);
    expect(isNightReloadOn()).toBe(true);
  });
  it('switched off: the timer does not reload and waits for the next night', () => {
    let on = false;
    const { d, timers, reload } = harness({ enabled: () => on });
    scheduleNightlyReload(d);
    timers.shift()!.fn();
    expect(reload).not.toHaveBeenCalled();
    expect(timers).toHaveLength(1);
    expect(timers[0]!.ms).toBeGreaterThan(20 * 3_600_000 - 1_800_000);
    on = true; // switched on again before the next night: it reloads then
    timers.shift()!.fn();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe('stableRandom: the same minute for a screen all day', () => {
  it('is in [0, 1) and the same for the same screen and Kyiv date', () => {
    const a = stableRandom('screen-a', '2026-01-07');
    expect(a).toBeGreaterThanOrEqual(0);
    expect(a).toBeLessThan(1);
    expect(stableRandom('screen-a', '2026-01-07')).toBe(a);
  });
  it('differs between screens and between days', () => {
    const vals = new Set(['a', 'b', 'c', 'd', 'e', 'f'].map((s) => stableRandom(s, '2026-01-07')));
    expect(vals.size).toBeGreaterThan(3);
    expect(stableRandom('a', '2026-01-08')).not.toBe(stableRandom('a', '2026-01-07'));
  });
  it('browser deps use it: a reloaded page picks the same moment, wrong PC clock or not', () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 0, 7, 10, 0)); // device 12:00 Kyiv
    const a = browserNightlyDeps(
      () => true,
      () => true,
      'seed-1',
    ).random();
    setClockOffset(-3 * 3_600_000); // server says 09:00 UTC = 11:00 Kyiv, the same Kyiv day
    const b = browserNightlyDeps(
      () => true,
      () => true,
      'seed-1',
    ).random();
    expect(b).toBe(a);
    expect(kyivSeconds(Date.UTC(2026, 0, 7, 1, 0))).toBe(3 * 3_600);
  });
});
