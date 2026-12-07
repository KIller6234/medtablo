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

  it.each([10, 30, 45, 60])(
    'a %i s siren: whole sweeps fill it exactly, the level rises over a tenth (1-5 s), the end is at t0 + duration',
    (seconds) => {
      const { Ctor, made } = fakeContext('running');
      const a = createWebAudio(Ctor)!;
      a.play(seconds * 1000);
      const { osc, gain } = made[0]! as {
        osc: {
          start: ReturnType<typeof vi.fn>;
          stop: ReturnType<typeof vi.fn>;
          frequency: {
            setValueAtTime: ReturnType<typeof vi.fn>;
            linearRampToValueAtTime: ReturnType<typeof vi.fn>;
          };
        };
        gain: {
          gain: {
            setValueAtTime: ReturnType<typeof vi.fn>;
            linearRampToValueAtTime: ReturnType<typeof vi.fn>;
          };
        };
      };
      expect(osc.stop).toHaveBeenCalledWith(100 + seconds);
      // sweeps of about 4 s, each = 1 start + 2 ramps; the last sweep ends exactly at the end
      const sweeps = Math.max(1, Math.round(seconds / 4));
      expect(osc.frequency.setValueAtTime).toHaveBeenCalledTimes(sweeps);
      expect(osc.frequency.linearRampToValueAtTime).toHaveBeenCalledTimes(sweeps * 2);
      const ramps = osc.frequency.linearRampToValueAtTime.mock.calls.map((c) => c[1] as number);
      expect(ramps.at(-1)).toBeCloseTo(100 + seconds, 6);
      // rising: first ramp of the level at t0 + clamp(seconds / 10, 1, 5)
      const rise = Math.min(5, Math.max(1, seconds / 10));
      expect(gain.gain.linearRampToValueAtTime.mock.calls[0]![0]).toBeLessThanOrEqual(0.15);
      expect(gain.gain.linearRampToValueAtTime.mock.calls[0]![1]).toBeCloseTo(100 + rise, 6);
      expect(gain.gain.linearRampToValueAtTime.mock.calls.at(-1)).toEqual([0, 100 + seconds]);
    },
  );

  it('a new play replaces the old one; stop() and close() silence it and close the context', () => {
    const { ctx, Ctor, made } = fakeContext('running');
    const a = createWebAudio(Ctor)!;
    a.play(10_000);
    a.play(10_000);
    expect((made[0]!.osc.stop as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(1);
    a.close();
    expect(ctx.close).toHaveBeenCalled();
  });

  it('chime(): a short sine signal, unlike the siren; a later stop() does not cut it', () => {
    const { Ctor, made } = fakeContext('running');
    const a = createWebAudio(Ctor)!;
    a.chime();
    const osc = made[0]!.osc as unknown as {
      type: string;
      stop: ReturnType<typeof vi.fn>;
      frequency: { setValueAtTime: ReturnType<typeof vi.fn> };
    };
    expect(osc.type).toBe('sine');
    const notes = osc.frequency.setValueAtTime.mock.calls.map((c) => c[0] as number);
    expect(notes.length).toBeGreaterThanOrEqual(3);
    expect(notes).toEqual([...notes].sort((x, y) => x - y));
    expect(osc.stop.mock.calls[0]![0] - 100).toBeLessThanOrEqual(3);
    a.stop();
    expect(osc.stop).toHaveBeenCalledTimes(1);
  });

  it('chime() plays nothing while locked', () => {
    const { Ctor, made } = fakeContext('suspended');
    createWebAudio(Ctor)!.chime();
    expect(made).toHaveLength(0);
  });

  it('failures inside WebAudio never reach the caller', () => {
    const { ctx, Ctor } = fakeContext('running');
    ctx.createOscillator = () => {
      throw new Error('boom');
    };
    const a = createWebAudio(Ctor)!;
    expect(() => a.play(10_000)).not.toThrow();
    expect(() => a.chime()).not.toThrow();
    expect(() => a.stop()).not.toThrow();
  });
});
