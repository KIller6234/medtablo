// The e-mail gate (ADR 0028) next to the other cabinet hooks: a support session is not gated, and
// the resend is refused in a read-only cabinet like any unsafe route.
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { invalidateEntitlements } from '../platform/entitlements/index.js';
import { makeSupportKit, type SupportKit } from './impersonation-kit.js';

const DAY = 86_400_000;
const RESEND = '/api/account/email-verification/resend';
let s: SupportKit;
beforeAll(async () => {
  s = await makeSupportKit('evsg', { env: { REQUIRE_VERIFIED_EMAIL: 'true' } });
}, 600_000);
afterAll(async () => s.close());

const code = (r: { json(): unknown }) => (r.json() as { error?: { code: string } }).error?.code;

describe('REQUIRE_VERIFIED_EMAIL with a support session and a read-only cabinet', () => {
  it('does not block the staff member who acts as the owner, but blocks the owner', async () => {
    const clinic = await s.clinic();
    const support = await s.enter(clinic.id);
    expect((await s.client(support, 'GET', '/api/floors')).statusCode).toBe(200);
    const own = await s.plainSession(clinic.owner.id, clinic.id);
    const res = await s.client(own, 'GET', '/api/floors');
    expect([res.statusCode, code(res)]).toEqual([403, 'email_not_verified']);
  });

  it.each(['suspended', 'closed'] as const)(
    'refuses the resend in a %s cabinet',
    async (status) => {
      const clinic = await s.clinic();
      await s.ck.k.db.entitlement.create({
        data: {
          organizationId: clinic.id,
          productCode: 'medical',
          limits: { screens: 5, branches: 5, users: 5 },
          startsAt: new Date(Date.now() - 90 * DAY),
          endsAt: new Date(Date.now() + 30 * DAY),
          status,
          createdBy: 'system',
        },
      });
      invalidateEntitlements(clinic.id);
      await s.ck.k.db.user.update({
        where: { id: clinic.owner.id },
        data: { email: `${randomBytes(3).toString('hex')}@example.org` },
      });
      const own = await s.plainSession(clinic.owner.id, clinic.id);
      const res = await s.client(own, 'POST', RESEND, {});
      expect([res.statusCode, code(res)]).toEqual([403, `access_${status}`]);
    },
  );
});
