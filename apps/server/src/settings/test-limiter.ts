// Limits STARTS of the alert test mode (6.6): nobody may flicker the boards of a clinic.
// «Відбій» is never counted or blocked (stopping a test must always work).
const MIN_GAP_MS = 30_000;
const PER_MINUTE = 3;
const PER_HOUR = 20;
const HOUR_MS = 3_600_000;

export type LimiterResult = { ok: true } | { ok: false; retryAfterSec: number };

export function createTestLimiter() {
  const starts = new Map<string, number[]>();
  const recent = (org: string, now: number): number[] => {
    const list = (starts.get(org) ?? []).filter((t) => now - t < HOUR_MS);
    if (list.length === 0) starts.delete(org);
    else starts.set(org, list);
    return list;
  };
  const wait = (ms: number): LimiterResult => ({
    ok: false,
    retryAfterSec: Math.max(1, Math.ceil(ms / 1000)),
  });
  return {
    check(org: string, now: number): LimiterResult {
      const list = recent(org, now);
      const last = list[list.length - 1];
      if (last !== undefined && now - last < MIN_GAP_MS) return wait(MIN_GAP_MS - (now - last));
      const minute = list.filter((t) => now - t < 60_000);
      if (minute.length >= PER_MINUTE) return wait(60_000 - (now - minute[0]!));
      if (list.length >= PER_HOUR) return wait(HOUR_MS - (now - list[0]!));
      return { ok: true };
    },
    record(org: string, now: number): void {
      starts.set(org, [...recent(org, now), now]);
    },
    reset(): void {
      starts.clear();
    },
    size: () => starts.size,
  };
}
export type TestLimiter = ReturnType<typeof createTestLimiter>;
