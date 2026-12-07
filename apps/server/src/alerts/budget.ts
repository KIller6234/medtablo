// A hard in-process ceiling on requests to Ukraine Alarm: at most `max` in any rolling window,
// whatever the loop does (restarts of the timer, bugs, a forced poll, later a webhook trigger).
// The provider's real limit is unknown and low (a 429 came after ~5 requests in a minute), so the
// default is 2 per minute (ADR 0015 decision 1); `UKRAINEALARM_MAX_REQ_PER_MIN` changes it.
export const UPSTREAM_BUDGET_PER_MINUTE = 2;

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
    /** Takes one slot; false = the cap is reached (nothing is recorded). */
    tryTake(): boolean {
      const t = now();
      prune(t);
      if (stamps.length >= max) return false;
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
