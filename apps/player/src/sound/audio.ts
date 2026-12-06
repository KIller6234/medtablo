import type { SirenAudio } from './siren.js';

export interface WebAudio extends SirenAudio {
  /** The context is not running: the browser blocks sound until a user gesture. */
  locked(): boolean;
  /** Call from a user gesture: starts the context. */
  unlock(): void;
  /** Called when `locked()` may have changed. Returns the unsubscribe. */
  onChange(fn: () => void): () => void;
  close(): void;
}

type Ctor = new () => AudioContext;
const VOLUME = 0.09; // the prototype's level: loud enough in a corridor, no clipping on a TV speaker
const LOW_HZ = 420;
const HIGH_HZ = 900;
const SWEEP_S = 4;

/** The browser's AudioContext, or null (old WebView, tests): the board then simply has no sound. */
export function createWebAudio(
  Context: Ctor | undefined = globalThis.AudioContext ??
    (globalThis as { webkitAudioContext?: Ctor }).webkitAudioContext,
): WebAudio | null {
  if (!Context) return null;
  let ctx: AudioContext;
  try {
    ctx = new Context(); // created suspended unless the browser allows autoplay
  } catch {
    return null;
  }
  let current: { osc: OscillatorNode; gain: GainNode } | null = null;

  const stop = () => {
    const c = current;
    current = null;
    if (!c) return;
    try {
      c.gain.gain.cancelScheduledValues(0);
      c.gain.gain.setValueAtTime(0, ctx.currentTime);
      c.osc.stop();
    } catch {
      /* already stopped */
    }
  };
  return {
    locked: () => ctx.state !== 'running',
    unlock() {
      void ctx.resume().catch(() => undefined);
    },
    onChange(fn) {
      ctx.addEventListener('statechange', fn);
      return () => ctx.removeEventListener('statechange', fn);
    },
    play(ms) {
      stop();
      if (ctx.state !== 'running') return; // locked: never queue a late siren for later
      try {
        const sec = ms / 1000;
        const t0 = ctx.currentTime;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sawtooth';
        for (let x = 0; x < sec; x += SWEEP_S) {
          osc.frequency.setValueAtTime(LOW_HZ, t0 + x);
          osc.frequency.linearRampToValueAtTime(HIGH_HZ, t0 + x + SWEEP_S / 2);
          osc.frequency.linearRampToValueAtTime(LOW_HZ, t0 + x + SWEEP_S);
        }
        // Rising: the level fades in over the first second, out over the last 0.3 s.
        gain.gain.setValueAtTime(0.01, t0);
        gain.gain.linearRampToValueAtTime(VOLUME, t0 + 1);
        gain.gain.setValueAtTime(VOLUME, t0 + sec - 0.3);
        gain.gain.linearRampToValueAtTime(0, t0 + sec);
        osc.connect(gain).connect(ctx.destination);
        osc.start(t0);
        osc.stop(t0 + sec);
        osc.onended = () => {
          if (current?.osc === osc) current = null;
        };
        current = { osc, gain };
      } catch {
        current = null;
      }
    },
    stop,
    close() {
      stop();
      void ctx.close().catch(() => undefined);
    },
  };
}
