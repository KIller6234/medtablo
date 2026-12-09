import { describe, expect, it } from 'vitest';
import type { AppError } from '../../http-errors.js';
import type { CheckResult, Entitlements, LimitKind } from './check.js';
import { assertCanCreate } from './enforce.js';

const db = {} as never;
const answering = (result: CheckResult) =>
  ({ check: async () => result }) as unknown as Entitlements;
const run = (result: CheckResult, kind: LimitKind = 'screens') =>
  assertCanCreate(answering(result), 'org', kind, db);
const failure = (result: CheckResult, kind?: LimitKind) =>
  run(result, kind).then(
    () => undefined,
    (e: AppError) => ({ status: e.statusCode, code: e.code, message: e.message }),
  );

describe('assertCanCreate', () => {
  it.each(['no_access', 'not_started', 'option_disabled'] as const)(
    'does not block creation on %s (ADR 0017)',
    async (reason) => {
      await expect(run({ ok: false, reason })).resolves.toBeUndefined();
    },
  );

  it('blocks a suspended access', async () => {
    expect(await failure({ ok: false, reason: 'suspended' })).toMatchObject({
      status: 403,
      code: 'access_suspended',
    });
  });

  it('blocks a closed access and a branch outside it', async () => {
    expect(await failure({ ok: false, reason: 'closed' })).toMatchObject({
      status: 403,
      code: 'access_closed',
    });
    expect(await failure({ ok: false, reason: 'branch_not_allowed' })).toMatchObject({
      status: 403,
      code: 'branch_not_allowed',
    });
  });

  it.each([
    ['screens', 0, '0 екранів'],
    ['screens', 1, '1 екран,'],
    ['screens', 3, '3 екрани'],
    ['screens', 11, '11 екранів'],
    ['screens', 21, '21 екран,'],
    ['users', 1, '1 користувача,'],
    ['users', 2, '2 користувачі,'],
    ['users', 5, '5 користувачів'],
    ['branches', 1, '1 філію,'],
    ['branches', 4, '4 філії'],
    ['branches', 12, '12 філій'],
  ] as const)('names the number of %s: %d', async (kind, limit, words) => {
    const got = await failure({ ok: false, reason: 'limit_reached', limit }, kind);
    expect(got).toMatchObject({ status: 409, code: 'limit_reached' });
    expect(got!.message).toContain(`Ваш тариф дозволяє ${words}`);
    expect(got!.message).toContain('зверніться до адміністратора платформи');
  });
});
