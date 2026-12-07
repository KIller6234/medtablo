// Shared skeleton of the pollers (skill integrations): one timer chain per source, never two runs
// at once, the run itself says how long to wait next (success interval, backoff, Retry-After), and a
// crash of one run never ends the loop. Timers are unref'ed: they never keep the process alive.
export const BASE_INTERVAL_MS = 30_000;
export const MAX_BACKOFF_MS = 5 * 60_000;

/** 30 s, 30, 60, 120, 240, then 5 min, by the number of consecutive failures. */
export function backoffMs(
  consecutiveErrors: number,
  baseMs = BASE_INTERVAL_MS,
  maxMs = MAX_BACKOFF_MS,
): number {
  const n = Number.isFinite(consecutiveErrors) ? Math.max(0, Math.floor(consecutiveErrors)) : 0;
  if (n <= 1) return baseMs;
  return Math.min(maxMs, baseMs * 2 ** (n - 1));
}

export interface LoopOptions {
  /** One run; resolves with the delay before the next one. Should not throw. */
  run: () => Promise<number>;
  firstDelayMs?: number;
  /** Delay after a run that threw. */
  crashDelayMs?: number;
  /** Floor of every delay: a bug in `run` cannot make the loop faster than this. */
  minDelayMs?: number;
  onCrash?: (err: unknown) => void;
}

export function createLoop(o: LoopOptions) {
  const minDelay = o.minDelayMs ?? 1_000;
  let timer: NodeJS.Timeout | null = null;
  let current: Promise<void> | null = null;
  let stopped = true;

  const schedule = (ms: number) => {
    if (stopped) return;
    timer = setTimeout(
      () => {
        timer = null;
        current = (async () => {
          let next: number;
          try {
            next = await o.run();
          } catch (err) {
            o.onCrash?.(err);
            next = o.crashDelayMs ?? BASE_INTERVAL_MS;
          }
          schedule(Math.max(minDelay, Number.isFinite(next) ? next : BASE_INTERVAL_MS));
        })();
      },
      Math.max(0, ms),
    );
    timer.unref();
  };

  return {
    start(): void {
      if (!stopped) return;
      stopped = false;
      schedule(o.firstDelayMs ?? 0);
    },
    /** Stops scheduling and waits for the run in flight. */
    async stop(): Promise<void> {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
      await current?.catch(() => undefined);
    },
  };
}
export type Loop = ReturnType<typeof createLoop>;
