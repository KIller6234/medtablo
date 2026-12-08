// The generation guard: a read that was in flight during an invalidation must not be cached.
import { describe, expect, it, vi } from 'vitest';
import { cached, invalidateEntitlements } from './cache.js';

describe('cache generation guard', () => {
  it.each(['never invalidated before', 'invalidated before'])(
    'does not keep a value read across an invalidation (%s)',
    async (history) => {
      const org = `cache-guard ${history}`;
      if (history === 'invalidated before') invalidateEntitlements(org);
      let finish!: (value: string) => void;
      const slow = cached(org, 0, () => new Promise<string>((resolve) => (finish = resolve)));
      invalidateEntitlements(org);
      finish('stale');
      // The caller that asked before the change still gets its own answer.
      expect(await slow).toBe('stale');
      const load = vi.fn(async () => 'fresh');
      expect(await cached(org, 1, load)).toBe('fresh');
      expect(await cached(org, 2, load)).toBe('fresh');
      expect(load).toHaveBeenCalledTimes(1);
    },
  );
});
