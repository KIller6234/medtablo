import { describe, expect, it, vi } from 'vitest';
import { createReloadGuard, RELOAD_MAX, RELOAD_WINDOW_MS } from './reloadGuard.js';
import { scheduleRecovery, SLOW_RETRY_MS } from './recover.js';

const mem = () => {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
  };
};

describe('reload-loop guard', () => {
  it('allows 3 reloads in 10 minutes, then refuses', () => {
    let t = 1_000_000;
    const g = createReloadGuard(mem(), () => t);
    for (let i = 0; i < RELOAD_MAX; i++) expect(g.take()).toBe(true);
    expect(g.take()).toBe(false);
    expect(g.count()).toBe(RELOAD_MAX);
    t += RELOAD_WINDOW_MS + 1;
    expect(g.count()).toBe(0);
    expect(g.take()).toBe(true);
  });
  it('survives a page reload (state lives in the storage) and a garbled value', () => {
    const s = mem();
    createReloadGuard(s, () => 5).take();
    expect(createReloadGuard(s, () => 6).count()).toBe(1);
    s.setItem('medtablo.reloads', '{oops');
    expect(createReloadGuard(s, () => 6).count()).toBe(0);
  });
  it('refuses when the storage cannot be written (no way to count = no loop)', () => {
    const g = createReloadGuard(
      {
        getItem: () => null,
        setItem: () => {
          throw new Error('denied');
        },
      },
      () => 1,
    );
    expect(g.take()).toBe(false);
  });
});

describe('scheduleRecovery', () => {
  const setup = () => {
    vi.useFakeTimers();
    let t = 1_000_000;
    const reload = vi.fn();
    const guard = createReloadGuard(mem(), () => t);
    return { reload, guard, go: (ms: number) => ((t += ms), vi.advanceTimersByTime(ms)) };
  };
  it('reloads after a growing delay', () => {
    const { reload, guard, go } = setup();
    scheduleRecovery({ guard, reload });
    go(2_999);
    expect(reload).not.toHaveBeenCalled();
    go(1);
    expect(reload).toHaveBeenCalledTimes(1);
    scheduleRecovery({ guard, reload });
    go(9_999);
    expect(reload).toHaveBeenCalledTimes(1);
    go(1);
    expect(reload).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });
  it('after the limit it keeps retrying slowly instead of looping', () => {
    const { reload, guard, go } = setup();
    for (let i = 0; i < RELOAD_MAX; i++) guard.take();
    scheduleRecovery({ guard, reload });
    go(30_000); // the backoff, then the guard refuses
    go(SLOW_RETRY_MS - 1);
    expect(reload).not.toHaveBeenCalled();
    go(1);
    expect(reload).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
  it('cancel stops it', () => {
    const { reload, guard, go } = setup();
    scheduleRecovery({ guard, reload })();
    go(SLOW_RETRY_MS * 2);
    expect(reload).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});
