// What `entitlements.check` read about an organization, kept for 60 s. Module-wide on purpose: the
// platform routes that change access only need `invalidateEntitlements`, not a service instance.
export const ENTITLEMENT_CACHE_MS = 60_000;

interface Entry {
  at: number;
  value: unknown;
}

const entries = new Map<string, Entry>();
/** Bumped by every invalidation: a read that started before it must not be cached. */
const generations = new Map<string, number>();

/** Call after the commit of every change of an organization's access or caps. */
export function invalidateEntitlements(organizationId: string): void {
  generations.set(organizationId, (generations.get(organizationId) ?? 0) + 1);
  entries.delete(organizationId);
}

export async function cached<T>(
  organizationId: string,
  now: number,
  load: () => Promise<T>,
): Promise<T> {
  const hit = entries.get(organizationId);
  if (hit && now >= hit.at && now - hit.at < ENTITLEMENT_CACHE_MS) return hit.value as T;
  const generation = generations.get(organizationId);
  const value = await load();
  if (generations.get(organizationId) === generation) {
    entries.set(organizationId, { at: now, value });
  }
  return value;
}
