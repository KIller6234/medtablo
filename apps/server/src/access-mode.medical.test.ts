// The flag `medical` of GET /api/access: the cabinet shows the clinic tabs (schedule, floors,
// queue) only to a clinic of the product `medical`; a clinic with no access record keeps them.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeSupportKit, type SupportKit } from './auth/impersonation-kit.js';
import { invalidateEntitlements } from './platform/entitlements/index.js';
import { endOfKyivDay, kyivDay, startOfKyivDay } from './platform/clients/dates.js';

const DAY = 86_400_000;
let s: SupportKit;

async function grant(organizationId: string, productCode: string, status: 'active' | 'closed') {
  await s.ck.k.db.entitlement.create({
    data: {
      organizationId,
      productCode,
      limits: { screens: 5, branches: 5, users: 5 },
      startsAt: startOfKyivDay(kyivDay(Date.now() - 30 * DAY)),
      endsAt: endOfKyivDay(kyivDay(Date.now() + 10 * DAY)),
      status,
      createdBy: 'system',
    },
  });
  invalidateEntitlements(organizationId);
}

async function medicalFlag(setup: (organizationId: string) => Promise<void>) {
  const clinic = await s.clinic();
  await setup(clinic.id);
  const cookie = await s.plainSession(clinic.owner.id, clinic.id);
  const res = await s.ck.k.app.inject({ method: 'GET', url: '/api/access', headers: { cookie } });
  expect(res.statusCode).toBe(200);
  return (res.json() as { medical?: boolean }).medical !== false;
}

beforeAll(async () => {
  s = await makeSupportKit('amed');
}, 600_000);
afterAll(async () => {
  await s.close();
});

describe('GET /api/access medical flag', () => {
  it('is true without any access record', async () => {
    expect(await medicalFlag(async () => {})).toBe(true);
  });
  it('is true with an open medical access', async () => {
    expect(await medicalFlag((id) => grant(id, 'medical', 'active'))).toBe(true);
  });
  it('is false for a clinic with only the product culture', async () => {
    expect(await medicalFlag((id) => grant(id, 'culture', 'active'))).toBe(false);
  });
  it('is true when both products are open', async () => {
    expect(
      await medicalFlag(async (id) => {
        await grant(id, 'medical', 'active');
        await grant(id, 'culture', 'active');
      }),
    ).toBe(true);
  });
  it('stays true for a closed medical access without another product (view-only cabinet)', async () => {
    expect(await medicalFlag((id) => grant(id, 'medical', 'closed'))).toBe(true);
  });
  it('is false for a closed medical access when another product is open', async () => {
    expect(
      await medicalFlag(async (id) => {
        await grant(id, 'medical', 'closed');
        await grant(id, 'sport', 'active');
      }),
    ).toBe(false);
  });
  it('is false and not true for a clinic with only the product transport', async () => {
    const clinic = await s.clinic();
    await grant(clinic.id, 'transport', 'active');
    const cookie = await s.plainSession(clinic.owner.id, clinic.id);
    const res = await s.ck.k.app.inject({ method: 'GET', url: '/api/access', headers: { cookie } });
    const body = res.json() as { medical?: boolean; transport?: boolean };
    expect(body.medical).toBe(false);
    expect(body.transport).toBe(true);
  });
  it('ignores the open access of another organization', async () => {
    const other = await s.clinic();
    await grant(other.id, 'culture', 'active');
    expect(await medicalFlag(async () => {})).toBe(true);
    const clinic = await s.clinic();
    const cookie = await s.plainSession(clinic.owner.id, clinic.id);
    const res = await s.ck.k.app.inject({ method: 'GET', url: '/api/access', headers: { cookie } });
    expect((res.json() as { culture?: boolean }).culture).not.toBe(true);
  });
});
