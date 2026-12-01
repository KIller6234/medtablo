/**
 * Hashes of screen tokens that this process has seen succeed (a heartbeat, a pairing, a "paired"
 * status). It only decides whether a request is subject to the "unknown token" throttle BEFORE
 * the database is asked; it never authenticates anything (the database row stays the only proof,
 * so deleting a screen revokes its token at once). Bounded: the oldest hashes are evicted.
 */
export function createKnownTokens(cap = 10_000) {
  const seen = new Set<string>();
  return {
    /** A revoked token (the database no longer has it) must count as unknown again. */
    delete: (hash: string) => seen.delete(hash),
    has: (hash: string) => seen.has(hash),
    add(hash: string): void {
      seen.delete(hash); // re-insert: most recent last
      seen.add(hash);
      if (seen.size > cap) {
        const oldest = seen.values().next().value;
        if (oldest !== undefined) seen.delete(oldest);
      }
    },
  };
}
export type KnownTokens = ReturnType<typeof createKnownTokens>;
