// Mails in our name must not become a spam tool, and must not be blockable either. In memory, bounded:
// when full the oldest keys go. Ceilings, each counted when an invitation is issued:
//  - a clinic to one address: 3 a day (the pair clinic + address),
//  - one address from every clinic together: 10 a day (confirmation mails count too),
//  - one clinic: 50 invitations a day, 60 invitation and confirmation mails together,
//  - the platform's owner invitations: 5 a day per client, outside the other two. A clinic's
//    administrator cannot use up the first owner invitation of another clinic by inviting its address.
import { AppError } from '../http-errors.js';
import { BoundedTtlCache } from '../rate-limit.js';

const DAY_MS = 86_400_000;
const PER_PAIR = 3;
const PER_ADDRESS = 10;
const PER_CLIENT_PLATFORM = 5;
/** Invitations of one clinic a day (the hourly limit alone allows 720). */
const PER_CLIENT = 50;
/** Invitation and verification mails of one clinic together. */
const MAILS_PER_CLIENT = 60;
const CAP = 20_000;

export interface RecipientLimiter {
  /** Throws 429 when an invitation of a clinic to `email` would pass a ceiling. Does not count. */
  check(organizationId: string, email: string): void;
  /** Counts one invitation of a clinic actually issued. */
  record(organizationId: string, email: string): void;
  /** Platform owner invitations, per client. */
  checkPlatform(organizationId: string): void;
  recordPlatform(organizationId: string): void;
  /** May a confirmation mail of this clinic go to `email` today? Does not count. */
  /** 0 = yes; otherwise how long until the ceiling that refuses it is over, ms. */
  verificationWaitMs(organizationId: string, email: string): number;
  recordVerification(organizationId: string, email: string): void;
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
      if (
        count(`invites:${organizationId}`) >= PER_CLIENT ||
        count(`mails:${organizationId}`) >= MAILS_PER_CLIENT
      ) {
        throw refuse(
          'invitation_rate_limited',
          'Заклад надіслав забагато запрошень за добу, спробуйте завтра',
        );
      }
    },
    record(organizationId, email) {
      bump(`pair:${organizationId}:${email}`);
      bump(`addr:${email}`);
      bump(`invites:${organizationId}`);
      bump(`mails:${organizationId}`);
    },
    verificationWaitMs(organizationId, email) {
      const wait = (key: string, max: number) => {
        const seen = cache.get(key)?.value;
        return seen && seen.count >= max ? Math.max(1, seen.until - clock()) : 0;
      };
      return Math.max(
        wait(`addr:${email}`, PER_ADDRESS),
        wait(`mails:${organizationId}`, MAILS_PER_CLIENT),
      );
    },
    recordVerification(organizationId, email) {
      bump(`addr:${email}`);
      bump(`mails:${organizationId}`);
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
