import { WindowLimiter } from '../screens/window-limiter.js';
import type { WsLimits } from './limits.js';

export type Admit = { ok: true } | { ok: false; status: 429 | 503; retryAfterSec: number };

/** What admission may do to an unauthenticated socket: push it out to make room. */
export interface UnauthHandle {
  evict(): void;
}

/**
 * Admission of sockets before and right after the upgrade: new attempts per minute, live and
 * unauthenticated sockets per IP bucket (keys are `ipBucketKey` values), and the process-wide cap
 * of UNAUTHENTICATED sockets (at the cap one is evicted: from the IP bucket holding the most of them,
 * its oldest; never one whose `auth` lookup is in flight). Authenticated capacity (`perProcess`, per
 * organization) is enforced by the registry at authentication, so unauthenticated sockets can
 * never use it up.
 */
export function createAdmission(limits: WsLimits, clock: () => number) {
  const attempts = new WindowLimiter(limits.perIpPerMin, 60_000, clock);
  const live = new Map<string, number>();
  const unauth = new Map<string, number>();
  /** Unauthenticated sockets eligible for eviction (no `auth` in flight), per IP bucket, oldest first. */
  const waiting = new Map<string, Set<UnauthHandle>>();
  let total = 0;
  let unauthTotal = 0;
  /** Evicted but not yet closed: they no longer count against the cap (their close is async). */
  const evicting = new Set<UnauthHandle>();

  const forget = (ip: string, handle: UnauthHandle) => {
    const set = waiting.get(ip);
    if (!set) return;
    set.delete(handle);
    if (set.size === 0) waiting.delete(ip);
  };
  /** The oldest waiting socket of the IP bucket that holds the most of them. */
  const pickVictim = (): { ip: string; handle: UnauthHandle } | null => {
    let best: { ip: string; set: Set<UnauthHandle> } | null = null;
    for (const [ip, set] of waiting) if (!best || set.size > best.set.size) best = { ip, set };
    const handle = best?.set.values().next().value;
    return best && handle ? { ip: best.ip, handle } : null;
  };

  const get = (m: Map<string, number>, k: string) => m.get(k) ?? 0;
  const bump = (m: Map<string, number>, k: string, d: number) => {
    const n = get(m, k) + d;
    if (n <= 0) m.delete(k);
    else m.set(k, n);
  };

  /** Per-IP limits; checked without owning a socket (does not count one). */
  function peek(ip: string): Admit {
    if (get(live, ip) >= limits.perIpLive || get(unauth, ip) >= limits.perIpUnauth) {
      return { ok: false, status: 429, retryAfterSec: 60 };
    }
    return { ok: true };
  }

  return {
    /** Before the upgrade: counts the attempt, then peeks. */
    attempt(ip: string): Admit {
      const v = attempts.hit(ip);
      if (!v.ok) return { ok: false, status: 429, retryAfterSec: v.retryAfterSec };
      return peek(ip);
    },
    /**
     * After the upgrade (the socket exists): re-check, count it as live + unauthenticated and, at
     * the process cap, push the oldest unauthenticated socket out.
     */
    admit(ip: string, handle: UnauthHandle): Admit {
      const p = peek(ip);
      if (!p.ok) return p;
      while (unauthTotal - evicting.size >= limits.perProcessUnauth) {
        const victim = pickVictim();
        // Everything left is mid-authentication (bounded by the lookup queue): refuse the newcomer.
        if (!victim) return { ok: false, status: 503, retryAfterSec: 5 };
        forget(victim.ip, victim.handle);
        evicting.add(victim.handle);
        victim.handle.evict();
      }
      total += 1;
      unauthTotal += 1;
      bump(live, ip, 1);
      bump(unauth, ip, 1);
      let set = waiting.get(ip);
      if (!set) waiting.set(ip, (set = new Set()));
      set.add(handle);
      return { ok: true };
    },
    /** The `auth` message arrived and its lookup runs: this socket must not be evicted now. */
    pin(ip: string, handle: UnauthHandle): void {
      forget(ip, handle);
    },
    authenticated(ip: string, handle: UnauthHandle): void {
      forget(ip, handle);
      evicting.delete(handle);
      unauthTotal -= 1;
      bump(unauth, ip, -1);
    },
    /** The socket is gone; `wasUnauth` when it never authenticated. */
    release(ip: string, wasUnauth: boolean, handle: UnauthHandle): void {
      total -= 1;
      forget(ip, handle);
      evicting.delete(handle);
      bump(live, ip, -1);
      if (wasUnauth) {
        unauthTotal -= 1;
        bump(unauth, ip, -1);
      }
    },
    stats: () => ({ live: total, unauthenticated: unauthTotal, ips: live.size }),
  };
}
export type Admission = ReturnType<typeof createAdmission>;
