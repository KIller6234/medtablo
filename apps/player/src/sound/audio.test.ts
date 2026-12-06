import { describe, expect, it, vi } from 'vitest';
import { createWebAudio } from './audio.js';

/** A fake AudioContext that records what is scheduled. No real audio. */
function fakeContext(initial: 'running' | 'suspended' = 'suspended') {
  const listeners = new Set<() => void>();
  const made: { osc: Record<string, unknown>; gain: Record<string, unknown> }[] = [];
  const ctx = {
    state: initial as string,
    currentTime: 100,
    destination: {},
    resume: vi.fn(async () => {
      ctx.state = 'running';
      listeners.forEach((l) => l());
    }),
    close: vi.fn(async () => undefined),
    addEventListener: (_: string, fn: () => void) => listeners.add(fn),
    removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
    createOscillator: () => {
      const osc = {
        type: '',
        frequency: { setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn() },
        connect: (n: unknown) => n,
        start: vi.fn(),
        stop: vi.fn(),
        onended: null,
      };
      made.push({ osc, gain: {} });
      return osc;
    },
    createGain: () => {
      const gain = {
        gain: {
          setValueAtTime: vi.fn(),
          linearRampToValueAtTime: vi.fn(),
          cancelScheduledValues: vi.fn(),
        },
        connect: (n: unknown) => n,
      };
      made[made.length - 1]!.gain = gain;
      return gain;
    },
  };
  const Ctor = function () {
    return ctx;
  } as unknown as new () => AudioContext;
  return { ctx, Ctor, made };
}

describe('createWebAudio', () => {
  it('is null without AudioContext (old WebView) and when the constructor throws', () => {
    expect(createWebAudio(undefined as unknown as undefined)).toBeNull();
    const boom = function () {
      throw new Error('denied');
    } as unknown as new () => AudioContext;
    expect(createWebAudio(boom)).toBeNull();
  });

  it('a suspended context is "locked" and plays nothing (never queues a late siren)', () => {
    const { Ctor, made } = fakeContext('suspended');
    const a = createWebAudio(Ctor)!;
    expect(a.locked()).toBe(true);
    a.play(10_000);
    expect(made).toHaveLength(0);
  });

  it('unlock() resumes; the change callback fires and locked() turns false; stays unlocked', async () => {
    const { Ctor } = fakeContext('suspended');
    const a = createWebAudio(Ctor)!;
    const changed = vi.fn();
    a.onChange(changed);
    a.unlock();
    await Promise.resolve();
    expect(changed).toHaveBeenCalled();
    expect(a.locked()).toBe(false);
    a.unlock();
    expect(a.locked()).toBe(false);
  });

  it('a running context plays a ~10 s sawtooth sweep at a sane level, then stops itself', () => {
    const { Ctor, made } = fakeContext('running');
    const a = createWebAudio(Ctor)!;
    expect(a.locked()).toBe(false);
    a.play(10_000);
    const { osc, gain } = made[0]! as {
      osc: { type: string; start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> };
      gain: { gain: { linearRampToValueAtTime: ReturnType<typeof vi.fn> } };
    };
    expect(osc.type).toBe('sawtooth');
    expect(osc.start).toHaveBeenCalledWith(100);
    expect(osc.stop).toHaveBeenCalledWith(110);
    const levels = gain.gain.linearRampToValueAtTime.mock.calls.map((c) => c[0] as number);
    expect(Math.max(...levels)).toBeLessThanOrEqual(0.15); // never loud
  });

  it('a new play replaces the old one; stop() and close() silence it and close the context', () => {
    const { ctx, Ctor, made } = fakeContext('running');
    const a = createWebAudio(Ctor)!;
    a.play(10_000);
    a.play(10_000);
    expect((made[0]!.osc.stop as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(1);
    a.close();
    expect(ctx.close).toHaveBeenCalled();
  });

  it('failures inside WebAudio never reach the caller', () => {
    const { ctx, Ctor } = fakeContext('running');
    ctx.createOscillator = () => {
      throw new Error('boom');
    };
    const a = createWebAudio(Ctor)!;
    expect(() => a.play(10_000)).not.toThrow();
    expect(() => a.stop()).not.toThrow();
  });
});
