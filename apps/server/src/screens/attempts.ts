import { AppError } from '../http-errors.js';
import type { ScreenLimits } from './limits.js';
import { WindowLimiter } from './window-limiter.js';

export interface Actor {
  id: string;
  organizationId: string;
}

/**
 * Limits failed code entries of signed-in admins: per user and per organization (ADR 0005
 * section 2). Successes are not counted. Check and record happen in the same synchronous step as
 * the code lookup, so parallel requests cannot all pass the check.
 */
export function createAttempts(limits: ScreenLimits, clock: () => number) {
  const perUser = new WindowLimiter(limits.userFails, limits.userWindowMs, clock);
  const perOrg = new WindowLimiter(limits.orgFails, limits.orgWindowMs, clock);
  return {
    /** Throws 429 when the actor is blocked. */
    assertAllowed(a: Actor): void {
      const v = [perUser.peek(a.id), perOrg.peek(a.organizationId)].find((x) => !x.ok);
      if (v) {
        throw new AppError(
          429,
          'pair_rate_limited',
          'Забагато невдалих спроб. Спробуйте пізніше.',
          { retryAfterSec: v.retryAfterSec },
        );
      }
    },
    recordFailure(a: Actor): void {
      perUser.record(a.id);
      perOrg.record(a.organizationId);
    },
  };
}
export type Attempts = ReturnType<typeof createAttempts>;
