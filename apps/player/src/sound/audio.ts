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
/** A sweep (low -> high -> low) is about this long; the count is chosen so sweeps fill the sound exactly. */
const SWEEP_S = 4;
/** The level rises over the first tenth of the sound: at least 1 s (a 10 s siren), at most 5 s (60 s). */
const RISE_MIN_S = 1;
const RISE_MAX_S = 5;
const FADE_OUT_S = 0.3;
/** "All clear": a rising major triad of soft sine notes (C5 E5 G5), nothing like the sweeping siren. */
const CHIME_HZ = [523, 659, 784];
const NOTE_S = 0.4;
const CHIME_END_S = 1.8; // the last note rings out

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
        // Whole sweeps of about SWEEP_S fill the sound (no cut-off mid-sweep, any length 10-60 s).
        const sweeps = Math.max(1, Math.round(sec / SWEEP_S));
        const sweep = sec / sweeps;
        for (let i = 0; i < sweeps; i++) {
          const x = i * sweep;
          osc.frequency.setValueAtTime(LOW_HZ, t0 + x);
          osc.frequency.linearRampToValueAtTime(HIGH_HZ, t0 + x + sweep / 2);
          osc.frequency.linearRampToValueAtTime(LOW_HZ, t0 + x + sweep);
        }
        // Rising: the level fades in over the first tenth (1-5 s), out over the last 0.3 s.
        const rise = Math.min(RISE_MAX_S, Math.max(RISE_MIN_S, sec / 10));
        gain.gain.setValueAtTime(0.01, t0);
        gain.gain.linearRampToValueAtTime(VOLUME, t0 + rise);
        gain.gain.setValueAtTime(VOLUME, t0 + sec - FADE_OUT_S);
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
    chime() {
      if (ctx.state !== 'running') return;
      try {
        const t0 = ctx.currentTime;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        CHIME_HZ.forEach((hz, i) => osc.frequency.setValueAtTime(hz, t0 + i * NOTE_S));
        gain.gain.setValueAtTime(0, t0);
        gain.gain.linearRampToValueAtTime(VOLUME * 2, t0 + 0.05); // a sine sounds softer
        gain.gain.setValueAtTime(VOLUME * 2, t0 + CHIME_HZ.length * NOTE_S);
        gain.gain.linearRampToValueAtTime(0, t0 + CHIME_END_S);
        osc.connect(gain).connect(ctx.destination);
        osc.start(t0);
        osc.stop(t0 + CHIME_END_S);
      } catch {
        /* no sound */
      }
    },
    stop,
    close() {
      stop();
      void ctx.close().catch(() => undefined);
    },
  };
}
