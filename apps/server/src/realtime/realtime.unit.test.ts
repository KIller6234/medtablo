import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createChanges } from './changes.js';
import { createPublisher } from './publisher.js';
import { createVersions } from './versions.js';

describe('versions', () => {
  it('start at the given value, grow by one per bump, and are independent per organization', () => {
    const v = createVersions(1000);
    expect(v.get('a')).toBe(1000);
    expect(v.bump('a')).toBe(1001);
    expect(v.bump('a')).toBe(1002);
    expect(v.get('b')).toBe(1000);
  });

  it('a restarted process starts above the old one (boot time as the first value)', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1_700_000_000_000);
      const first = createVersions();
      first.bump('a');
      vi.setSystemTime(1_700_000_005_000);
      const second = createVersions();
      expect(second.get('a')).toBeGreaterThan(first.get('a'));
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('publisher (debounce 250 ms, max wait 1 s)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const make = () => {
    const sink = vi.fn<(org: string, version: number) => void>();
    const p = createPublisher({ sink, version: () => 7 });
    return { sink, p };
  };

  it('coalesces a burst into one message after the quiet period', () => {
    const { sink, p } = make();
    for (let i = 0; i < 50; i++) {
      p.schedule('a');
      vi.advanceTimersByTime(10);
    }
    expect(sink).not.toHaveBeenCalled();
    vi.advanceTimersByTime(250);
    expect(sink.mock.calls).toEqual([['a', 7]]);
  });

  it('a continuous burst still publishes at least once a second', () => {
    const { sink, p } = make();
    for (let i = 0; i < 25; i++) {
      p.schedule('a');
      vi.advanceTimersByTime(100); // never quiet for 250 ms
    }
    expect(sink.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(sink.mock.calls.length).toBeLessThanOrEqual(3);
  });

  it('keeps organizations apart and flush() publishes what is pending now', () => {
    const { sink, p } = make();
    p.schedule('a');
    p.schedule('b');
    p.flush();
    expect(sink.mock.calls.map((c) => c[0]).sort()).toEqual(['a', 'b']);
    vi.advanceTimersByTime(5000);
    expect(sink).toHaveBeenCalledTimes(2);
  });

  it('a throwing sink is reported, never thrown', () => {
    const onError = vi.fn();
    const p = createPublisher({
      sink: () => {
        throw new Error('hub');
      },
      version: () => 1,
      onError,
    });
    p.schedule('a');
    expect(() => vi.advanceTimersByTime(300)).not.toThrow();
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('after close() schedule() does nothing (no timer is created during shutdown)', () => {
    const { sink, p } = make();
    p.close();
    p.schedule('a');
    expect(p.pendingCount()).toBe(0);
    vi.advanceTimersByTime(5000);
    expect(sink).not.toHaveBeenCalled();
  });

  it('close() drops pending publishes', () => {
    const { sink, p } = make();
    p.schedule('a');
    p.close();
    vi.advanceTimersByTime(5000);
    expect(sink).not.toHaveBeenCalled();
  });
});

describe('changes: dirty request, early and late bump', () => {
  const req = () => ({}) as never;

  it('bumps at the write and again when the request settles; publishes once', () => {
    vi.useFakeTimers();
    try {
      const sink = vi.fn();
      const c = createChanges({ initialVersion: 10, publish: sink });
      const r = req();
      const hooks = c.hooksFor(r);
      hooks.onWrite('a');
      expect(c.versions.get('a')).toBe(11); // early bump: the cache stops serving the old body
      hooks.onWrite('a');
      expect(c.versions.get('a')).toBe(12);
      c.settle(r);
      expect(c.versions.get('a')).toBe(13); // second bump after the commit
      c.settle(r); // settling twice does nothing
      expect(c.versions.get('a')).toBe(13);
      vi.advanceTimersByTime(300);
      expect(sink.mock.calls).toEqual([['a', 13]]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a request without writes changes nothing', () => {
    const c = createChanges({ initialVersion: 10 });
    c.settle(req());
    expect(c.versions.get('a')).toBe(10);
    expect(c.publisher.pendingCount()).toBe(0);
  });

  it('requests are independent of each other', () => {
    const c = createChanges({ initialVersion: 10 });
    const r1 = req();
    const r2 = req();
    c.hooksFor(r1).onWrite('a');
    c.settle(r2);
    expect(c.versions.get('a')).toBe(11);
    c.settle(r1);
    expect(c.versions.get('a')).toBe(12);
    c.publisher.close();
  });

  it('touch() (jobs without a request) bumps and schedules a publish', () => {
    const c = createChanges({ initialVersion: 10 });
    c.touch('z');
    expect(c.versions.get('z')).toBe(11);
    expect(c.publisher.pendingCount()).toBe(1);
    c.publisher.close();
  });
});
