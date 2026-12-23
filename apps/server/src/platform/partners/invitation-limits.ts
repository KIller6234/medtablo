// Mail in our name must not become a spam tool through a partner (ADR 0050). In memory, bounded, per
// day; counted when an invitation is actually issued. Two ceilings, outside the clinic ones of
// users/invitation-limits.ts (which still apply to the client):
//  - one partner: 20 owner invitations a day,
//  - one address: 2 a day from all partners together.
import { AppError } from '../../http-errors.js';
import { BoundedTtlCache } from '../../rate-limit.js';

const DAY_MS = 86_400_000;
const PER_PARTNER = 20;
const PER_ADDRESS = 2;
const CAP = 20_000;

export interface PartnerInviteLimiter {
  /** Throws 429 when one more invitation would pass a ceiling. Does not count. */
  check(partnerId: string, email: string): void;
  record(partnerId: string, email: string): void;
}

export function createPartnerInviteLimiter(clock: () => number): PartnerInviteLimiter {
  const cache = new BoundedTtlCache<{ count: number; until: number }>(CAP, clock);
  const count = (key: string) => cache.get(key)?.value.count ?? 0;
  const bump = (key: string) => {
    const now = clock();
    const cur = cache.get(key)?.value ?? { count: 0, until: now + DAY_MS };
    cur.count += 1;
    cache.set(key, cur, Math.max(1, cur.until - now));
  };
  return {
    check(partnerId, email) {
      const address = email.toLowerCase();
      if (count(`partner:${partnerId}`) >= PER_PARTNER) {
        throw new AppError(
          429,
          'partner_invitation_limited',
          'Партнер надіслав забагато запрошень за добу, спробуйте завтра',
        );
      }
      if (count(`addr:${address}`) >= PER_ADDRESS) {
        throw new AppError(
          429,
          'invitation_recipient_limited',
          'На цю адресу вже надіслано забагато запрошень, спробуйте завтра',
        );
      }
    },
    record(partnerId, email) {
      bump(`partner:${partnerId}`);
      bump(`addr:${email.toLowerCase()}`);
    },
  };
}
