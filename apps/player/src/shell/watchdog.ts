export interface WatchdogEnv {
  now(): number;
  visible(): boolean;
  /** One animation frame; returns a cancel function. */
  frame(cb: () => void): () => void;
  onVisibility(fn: () => void): () => void;
}

export const STALL_MS = 30_000;
const CHECK_MS = 5_000;

export const browserWatchdogEnv: WatchdogEnv = {
  now: () => Date.now(),
  visible: () => document.visibilityState === 'visible',
  frame: (cb) => {
    const id = requestAnimationFrame(cb);
    return () => cancelAnimationFrame(id);
  },
  onVisibility: (fn) => {
    document.addEventListener('visibilitychange', fn);
    return () => document.removeEventListener('visibilitychange', fn);
  },
};

/**
 * Frozen page detector (task 8.3): a visible page paints every frame; no frame for `stallMs`
 * (frozen main thread, stuck renderer, or a long sleep) calls `onStall`. A hidden tab stops
 * frames and throttles timers by design, so it is never judged; the clock restarts when it returns.
 */
export function startWatchdog(
  onStall: () => void,
  env: WatchdogEnv = browserWatchdogEnv,
  stallMs = STALL_MS,
  checkMs = CHECK_MS,
): () => void {
  let last = env.now();
  let cancel = () => undefined as void;
  const loop = () => {
    last = env.now();
    cancel = env.frame(loop);
  };
  loop();
  const off = env.onVisibility(() => {
    last = env.now();
  });
  let tick = env.now();
  const timer = setInterval(() => {
    const now = env.now();
    // Ticks far apart = the device slept or the timer was suspended: the frames stopped too, so
    // this silence says nothing about a frozen page. Start counting again.
    const suspended = now - tick > 2 * checkMs;
    tick = now;
    if (suspended) last = now;
    else if (env.visible() && now - last > stallMs) {
      last = now;
      onStall();
    }
  }, checkMs);
  return () => {
    clearInterval(timer);
    cancel();
    off();
  };
}
