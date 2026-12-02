import { randomInt } from 'node:crypto';
import type { ClientKind } from '@medtablo/shared';

export interface PendingPair {
  tokenHash: string;
  code: string;
  createdAt: number;
  expiresAt: number;
  /** `clientIp()` of the request that asked for the code. */
  ipKey: string;
  client: ClientKind;
  v: string;
  /** An admin is confirming this code right now (the DB insert is in flight). */
  claimed: boolean;
}

export type AddResult = { ok: true; entry: PendingPair } | { ok: false; reason: 'busy' | 'ip_cap' };

/** Where pending codes live. In-memory today; a table-backed one needs a new ADR (single process). */
export interface PairingStore {
  add(input: Omit<PendingPair, 'code' | 'createdAt' | 'expiresAt' | 'claimed'>): AddResult;
  byToken(tokenHash: string): PendingPair | undefined;
  /** A live, unclaimed code; claimed and expired ones are invisible. */
  byCode(code: string): PendingPair | undefined;
  /** Atomic (synchronous): marks the entry claimed and returns it, or undefined. */
  claim(code: string): PendingPair | undefined;
  unclaim(tokenHash: string): void;
  complete(tokenHash: string): void;
  size(): number;
}

export interface StoreLimits {
  ttlMs: number;
  /** Live codes of all callers together. */
  globalLive: number;
  /** Live codes per IP key. */
  ipLive: number;
}

const codeOf = () => String(randomInt(0, 1_000_000)).padStart(6, '0');

export function createMemoryPairingStore(limits: StoreLimits, clock: () => number): PairingStore {
  const byHash = new Map<string, PendingPair>();
  const byCodeMap = new Map<string, string>();

  const drop = (e: PendingPair) => {
    byHash.delete(e.tokenHash);
    if (byCodeMap.get(e.code) === e.tokenHash) byCodeMap.delete(e.code);
  };
  /**
   * Expired entries are removed lazily; `add` sweeps all of them (no timer needed). A claimed
   * entry is kept past its TTL: its insert is in flight, and dropping it now would leave a screen
   * with a token nobody holds. `complete` or `unclaim` ends the claim, the next access expires it.
   */
  const fresh = (e: PendingPair | undefined): PendingPair | undefined => {
    if (e && !e.claimed && e.expiresAt <= clock()) {
      drop(e);
      return undefined;
    }
    return e;
  };
  const sweep = () => {
    for (const e of [...byHash.values()]) fresh(e);
  };

  /** A live, unclaimed code. */
  function lookup(code: string): PendingPair | undefined {
    const h = byCodeMap.get(code);
    const e = h ? fresh(byHash.get(h)) : undefined;
    return e && !e.claimed ? e : undefined;
  }

  return {
    add(input) {
      sweep();
      if (byHash.size >= limits.globalLive) return { ok: false, reason: 'busy' };
      let mine = 0;
      for (const e of byHash.values()) if (e.ipKey === input.ipKey) mine += 1;
      if (mine >= limits.ipLive) return { ok: false, reason: 'ip_cap' };
      let code = codeOf();
      for (let i = 0; byCodeMap.has(code); i++) {
        if (i >= 50) return { ok: false, reason: 'busy' };
        code = codeOf();
      }
      const now = clock();
      const entry: PendingPair = {
        ...input,
        code,
        createdAt: now,
        expiresAt: now + limits.ttlMs,
        claimed: false,
      };
      byHash.set(entry.tokenHash, entry);
      byCodeMap.set(code, entry.tokenHash);
      return { ok: true, entry };
    },
    byToken: (h) => fresh(byHash.get(h)),
    byCode: lookup,
    claim(code) {
      const e = lookup(code);
      if (e) e.claimed = true;
      return e;
    },
    unclaim(h) {
      const e = byHash.get(h);
      if (e) {
        e.claimed = false;
        fresh(e);
      }
    },
    complete(h) {
      const e = byHash.get(h);
      if (e) drop(e);
    },
    size: () => byHash.size,
  };
}
