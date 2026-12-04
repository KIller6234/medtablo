/**
 * Per-organization version counter (ADR 0012 decisions 5-6). In memory and process-local: the
 * supported topology is one Node process. A version only ever grows; it starts at the boot time
 * in ms, so a restarted process never hands out a version a client or a cache entry still holds.
 */
export interface Versions {
  get(organizationId: string): number;
  /** Returns the new version. */
  bump(organizationId: string): number;
}

export function createVersions(initial: number = Date.now()): Versions {
  const map = new Map<string, number>();
  return {
    get: (id) => map.get(id) ?? initial,
    bump(id) {
      const next = (map.get(id) ?? initial) + 1;
      map.set(id, next);
      return next;
    },
  };
}
