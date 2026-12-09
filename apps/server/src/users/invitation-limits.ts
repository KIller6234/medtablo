// Mails in our name must not become a spam tool, and must not be blockable either. In memory, bounded:
// when full the oldest keys go. Three separate ceilings, each counted when an invitation is issued:
//  - a clinic to one address: 3 a day (the pair clinic + address),
//  - one address from every clinic together: 10 a day,
//  - the platform's owner invitations: 5 a day per client, outside the other two. A clinic's
//    administrator cannot use up the first owner invitation of another clinic by inviting its address.
import { AppError } from '../http-errors.js';
import { BoundedTtlCache } from '../rate-limit.js';

const DAY_MS = 86_400_000;
const PER_PAIR = 3;
const PER_ADDRESS = 10;
const PER_CLIENT_PLATFORM = 5;
const CAP = 20_000;

export interface RecipientLimiter {
  /** Throws 429 when an invitation of a clinic to `email` would pass a ceiling. Does not count. */
  check(organizationId: string, email: string): void;
  /** Counts one invitation of a clinic actually issued. */
  record(organizationId: string, email: string): void;
  /** Platform owner invitations, per client. */
  checkPlatform(organizationId: string): void;
  recordPlatform(organizationId: string): void;
}

export function createRecipientLimiter(clock: () => number): RecipientLimiter {
  const cache = new BoundedTtlCache<{ count: number; until: number }>(CAP, clock);
  const count = (key: string) => cache.get(key)?.value.count ?? 0;
  const bump = (key: string) => {
    const now = clock();
    const cur = cache.get(key)?.value ?? { count: 0, until: now + DAY_MS };
    cur.count += 1;
    cache.set(key, cur, Math.max(1, cur.until - now));
  };
  const refuse = (code: string, message: string) => new AppError(429, code, message);
  return {
    check(organizationId, email) {
      if (
        count(`pair:${organizationId}:${email}`) >= PER_PAIR ||
        count(`addr:${email}`) >= PER_ADDRESS
      ) {
        throw refuse(
          'invitation_recipient_limited',
          'На цю адресу вже надіслано забагато запрошень, спробуйте завтра',
        );
      }
    },
    record(organizationId, email) {
      bump(`pair:${organizationId}:${email}`);
      bump(`addr:${email}`);
    },
    checkPlatform(organizationId) {
      if (count(`platform:${organizationId}`) >= PER_CLIENT_PLATFORM) {
        throw refuse(
          'invitation_recipient_limited',
          'Забагато запрошень власника для цього клієнта за добу, спробуйте завтра',
        );
      }
    },
    recordPlatform(organizationId) {
      bump(`platform:${organizationId}`);
    },
  };
}
