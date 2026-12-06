// A hard in-process ceiling on requests to alerts.in.ua: at most `max` in any rolling window,
// whatever the loop does (restarts of the timer, bugs, manual "refresh now"). The documented limit
// is 12/min with a soft 8-10, so the default is 8 (docs/ALERTS.md, skill integrations).
export const UPSTREAM_BUDGET_PER_MINUTE = 8;

export interface RequestBudgetOptions {
  max?: number;
  windowMs?: number;
  now?: () => number;
}

export function createRequestBudget(o: RequestBudgetOptions = {}) {
  const max = o.max ?? UPSTREAM_BUDGET_PER_MINUTE;
  const windowMs = o.windowMs ?? 60_000;
  const now = o.now ?? Date.now;
  let stamps: number[] = [];
  const prune = (t: number) => {
    stamps = stamps.filter((s) => s > t - windowMs);
  };
  return {
    /**
     * Takes one slot. `reserve` keeps that many slots free for a more important caller (the
     * oblast request is never starved by hromada requests).
     */
    tryTake(opts: { reserve?: number } = {}): boolean {
      const t = now();
      prune(t);
      if (stamps.length >= max - (opts.reserve ?? 0)) return false;
      stamps.push(t);
      return true;
    },
    used(): number {
      prune(now());
      return stamps.length;
    },
    /** How long until a slot is free (0 when there is one). */
    retryAfterMs(): number {
      const t = now();
      prune(t);
      if (stamps.length < max) return 0;
      return Math.max(0, stamps[0]! + windowMs - t);
    },
  };
}
export type RequestBudget = ReturnType<typeof createRequestBudget>;
