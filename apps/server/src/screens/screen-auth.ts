import { hashScreenToken, SCREEN_TOKEN_RE, type ScreenIdentity } from './guards.js';
import type { KnownTokens } from './known-tokens.js';
import type { UnknownThrottle } from './unknown-throttle.js';

export type ScreenAuthResult =
  | { ok: true; screen: ScreenIdentity }
  /**
   * `invalid`: unknown, malformed, revoked, deleted; `throttled`: the unknown-token budget is
   * spent; `busy`: the lookup queue is full (refused at once); `gone`: the socket died while
   * waiting, no lookup was made.
   */
  | { ok: false; reason: 'invalid' | 'throttled' | 'busy' | 'gone' };

/** Lookups waiting for a free slot; beyond it an attempt is refused at once (memory, latency). */
export const AUTH_QUEUE_MAX = 64;

/**
 * Token authentication for a channel without HTTP semantics (the WebSocket). Same rules as the
 * heartbeat route: a malformed token never reaches the database; a token this process has not
 * seen succeed is subject to the unknown-token budget BEFORE the lookup; a failed lookup of such a
 * token is recorded. `resolve` is the shared core of `requireScreen`.
 */
export function createScreenAuth(deps: {
  resolve: (token: string) => Promise<ScreenIdentity | null>;
  known: KnownTokens;
  unknown: UnknownThrottle;
  /** Lookups running at once; a restart herd waits in a queue instead of draining the DB pool. */
  concurrency?: number;
  /** Waiting lookups allowed beyond `concurrency`. */
  maxQueue?: number;
}) {
  const max = deps.concurrency ?? 16;
  const maxQueue = deps.maxQueue ?? AUTH_QUEUE_MAX;
  let running = 0;
  const queue: (() => void)[] = [];
  /** `busy`: the queue is full; `gone`: the caller died while waiting (nothing was looked up). */
  const resolve = async (
    token: string,
    isDead: () => boolean,
  ): Promise<ScreenIdentity | null | 'busy' | 'gone'> => {
    if (running >= max) {
      if (queue.length >= maxQueue) return 'busy';
      await new Promise<void>((go) => queue.push(go));
      if (isDead()) {
        queue.shift()?.(); // pass the slot on: this one does not use it
        return 'gone';
      }
    }
    running += 1;
    try {
      return await deps.resolve(token);
    } finally {
      running -= 1;
      queue.shift()?.();
    }
  };
  return {
    /**
     * `isDead` tells that the socket is closed/closing: no lookup is made for it (a flood that
     * hangs up must not still cost database work). A token this process has not seen succeed is
     * charged to the unknown-token budget BEFORE the lookup (concurrent attempts cannot all slip
     * under the limit) and refunded when the lookup finds the screen.
     */
    async authenticate(
      token: string,
      ip: string,
      isDead: () => boolean = () => false,
    ): Promise<ScreenAuthResult> {
      if (!SCREEN_TOKEN_RE.test(token)) return { ok: false, reason: 'invalid' };
      if (isDead()) return { ok: false, reason: 'gone' };
      const wasKnown = deps.known.has(hashScreenToken(token));
      if (!wasKnown && !deps.unknown.verdict(ip).ok) return { ok: false, reason: 'throttled' };
      const receipt = wasKnown ? null : deps.unknown.record(ip);
      const refund = () => receipt && deps.unknown.refund(ip, receipt);
      let screen: ScreenIdentity | null | 'busy' | 'gone';
      try {
        screen = await resolve(token, isDead);
      } catch (err) {
        refund(); // a database failure is not the token's fault
        throw err;
      }
      if (screen === 'busy' || screen === 'gone') {
        refund();
        return { ok: false, reason: screen };
      }
      if (!screen) return { ok: false, reason: 'invalid' };
      refund();
      return { ok: true, screen };
    },
  };
}
export type ScreenAuth = ReturnType<typeof createScreenAuth>;
