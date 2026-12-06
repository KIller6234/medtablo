import { describe, expect, it, vi } from 'vitest';
import { startWatchdog, type WatchdogEnv } from './watchdog.js';

function setup() {
  vi.useFakeTimers();
  let visible = true;
  let frameCb: (() => void) | null = null;
  let visFn: (() => void) | null = null;
  const env: WatchdogEnv = {
    now: () => Date.now(),
    visible: () => visible,
    frame: (cb) => ((frameCb = cb), () => void (frameCb = null)),
    onVisibility: (fn) => ((visFn = fn), () => void (visFn = null)),
  };
  const onStall = vi.fn();
  const stop = startWatchdog(onStall, env, 30_000, 5_000);
  // A healthy page paints about every 16 ms; here once a second is enough.
  const run = (ms: number, paint: boolean) => {
    for (let i = 0; i < ms / 1000; i++) {
      vi.advanceTimersByTime(1000);
      if (paint) frameCb?.();
    }
  };
  return {
    onStall,
    stop,
    run,
    setVisible(v: boolean) {
      visible = v;
      visFn?.();
    },
  };
}

describe('stall watchdog', () => {
  it('a painting page never trips it', () => {
    const w = setup();
    w.run(300_000, true);
    expect(w.onStall).not.toHaveBeenCalled();
    w.stop();
    vi.useRealTimers();
  });
  it('no frames for 30 s while visible trips it once', () => {
    const w = setup();
    w.run(25_000, false);
    expect(w.onStall).not.toHaveBeenCalled();
    w.run(15_000, false);
    expect(w.onStall).toHaveBeenCalledTimes(1);
    w.stop();
    vi.useRealTimers();
  });
  it('a hidden tab (no frames, throttled timers) never trips it, and the clock restarts on return', () => {
    const w = setup();
    w.setVisible(false);
    w.run(600_000, false);
    expect(w.onStall).not.toHaveBeenCalled();
    w.setVisible(true);
    w.run(20_000, true);
    expect(w.onStall).not.toHaveBeenCalled();
    w.stop();
    vi.useRealTimers();
  });
  it('a clock jump of 1 h while visible (device sleep) is not a stall', () => {
    const w = setup();
    w.run(5_000, true);
    vi.setSystemTime(Date.now() + 3_600_000);
    w.run(1_000, false); // the timer fires before the first frame after the wake
    w.run(60_000, true);
    expect(w.onStall).not.toHaveBeenCalled();
    w.stop();
    vi.useRealTimers();
  });
  it('a throttled timer (ticks far apart) is not a stall; real silence after it still is', () => {
    const w = setup();
    vi.advanceTimersByTime(1_000);
    vi.setSystemTime(Date.now() + 40_000);
    vi.advanceTimersByTime(5_000); // one late tick
    expect(w.onStall).not.toHaveBeenCalled();
    w.run(40_000, false);
    expect(w.onStall).toHaveBeenCalledTimes(1);
    w.stop();
    vi.useRealTimers();
  });
  it('stop removes the timer', () => {
    const w = setup();
    w.stop();
    w.run(120_000, false);
    expect(w.onStall).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});
