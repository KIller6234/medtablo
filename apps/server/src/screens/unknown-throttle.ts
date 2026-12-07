import { MINUTE_MS, type ScreenLimits } from './limits.js';
import { WindowLimiter, type Verdict } from './window-limiter.js';

/**
 * Budget of lookups with tokens this process has never seen succeed (per IP key and for the whole
 * process). The IP key is always `ipBucketKey(clientIp(req))` (HTTP gets it from `registerScreens`,
 * the WebSocket computes the same), never a raw address. ONE instance serves the heartbeat/state routes AND the WebSocket auth, so a guessing
 * flood is stopped before the database whichever door it uses. Peeked BEFORE the lookup; only a
 * failed lookup of an unknown token is recorded.
 */
/** Windows the two counters were charged in (see `WindowLimiter.refund`). */
export interface Receipt {
  ip: number;
  all: number;
}

export function createUnknownThrottle(limits: ScreenLimits, clock: () => number) {
  const byIp = new WindowLimiter(limits.heartbeatUnknownPerMin, MINUTE_MS, clock);
  const global = new WindowLimiter(limits.heartbeatUnknownGlobalPerMin, MINUTE_MS, clock);
  return {
    verdict(ip: string): Verdict {
      const a = byIp.peek(ip);
      return a.ok ? global.peek('all') : a;
    },
    /** Refund of a `record` made before the lookup (the token turned out to be valid). */
    refund(ip: string, receipt: Receipt): void {
      byIp.refund(ip, receipt.ip);
      global.refund('all', receipt.all);
    },
    record(ip: string): Receipt {
      return { ip: byIp.record(ip), all: global.record('all') };
    },
  };
}
export type UnknownThrottle = ReturnType<typeof createUnknownThrottle>;
