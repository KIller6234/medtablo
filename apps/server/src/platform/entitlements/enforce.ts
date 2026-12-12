// What a client route does with the answer of `check` when it creates something (ДП-6): existing
// objects are never touched.
import { AppError } from '../../http-errors.js';
import type { Entitlements, LimitKind, UsageCounter } from './check.js';

/** The product of the client cabinet until a second sector exists. */
export const CLIENT_PRODUCT = 'medical';

const WORDS: Record<LimitKind, Partial<Record<Intl.LDMLPluralRule, string>> & { many: string }> = {
  screens: { one: 'екран', few: 'екрани', many: 'екранів' },
  branches: { one: 'філію', few: 'філії', many: 'філій' },
  users: { one: 'користувача', few: 'користувачі', many: 'користувачів' },
};
const plural = new Intl.PluralRules('uk');

/**
 * Throws when the access forbids one more object. `no_access` stays unlimited (ADR 0017); a
 * suspended or closed cabinet creates nothing (ADR 0021). Run it inside the serializable transaction that
 * creates the row, with that transaction as `db`.
 */
export async function assertCanCreate(
  entitlements: Entitlements,
  organizationId: string,
  kind: LimitKind,
  db: UsageCounter,
): Promise<void> {
  const result = await entitlements.check(organizationId, CLIENT_PRODUCT, `limit:${kind}`, { db });
  if (result.ok) return;
  if (result.reason === 'limit_reached') {
    const limit = result.limit!;
    const word = WORDS[kind][plural.select(limit)] ?? WORDS[kind].many;
    throw new AppError(
      409,
      'limit_reached',
      `Ваш тариф дозволяє ${limit} ${word}, зверніться до адміністратора платформи`,
      { limit },
    );
  }
  // `not_started` is deliberately absent: a returning client's not-started access is refused earlier by
  // the read-only hook of access-mode.ts (preParsing, `access_not_started`); a first access that starts
  // later leaves the cabinet working (R1.3, ADR 0021).
  if (result.reason === 'closed') {
    throw new AppError(
      403,
      'access_closed',
      'Доступ до продукту завершено, зверніться до адміністратора платформи',
    );
  }
  if (result.reason === 'suspended') {
    throw new AppError(
      403,
      'access_suspended',
      'Доступ призупинено, зверніться до адміністратора платформи',
    );
  }
  if (result.reason === 'branch_not_allowed') {
    throw new AppError(403, 'branch_not_allowed', 'Ця філія не входить у ваш тариф');
  }
}
