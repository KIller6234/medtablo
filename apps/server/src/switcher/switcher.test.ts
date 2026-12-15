// The product/branch switcher of the cabinet (КК-3): what the signed-in user may pick, nothing of
// other organizations; the saved choice is checked here, not trusted.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeSupportKit, type SupportKit } from '../auth/impersonation-kit.js';
import { MAX_BRANCHES } from './routes.js';
import { invalidateEntitlements } from '../platform/entitlements/index.js';

let s: SupportKit;
const DAY = 86_400_000;
beforeAll(async () => {
  s = await makeSupportKit('swtch');
}, 600_000);
afterAll(async () => {
  await s.close();
});

type Status = 'trial' | 'active' | 'suspended' | 'closed';
async function clinicWith(
  grants: { product: string; status: Status; branchIds?: string[] }[],
  branchNames: string[] = [],
) {
  const clinic = await s.clinic();
  const branches: string[] = [];
  for (const name of branchNames) {
    const b = await s.ck.k.db.branch.create({ data: { organizationId: clinic.id, name } });
    branches.push(b.id);
  }
  await s.ck.k.db.entitlement.deleteMany({ where: { organizationId: clinic.id } });
  for (const g of grants) {
    await s.ck.k.db.entitlement.create({
      data: {
        organizationId: clinic.id,
        productCode: g.product,
        limits: { screens: 5, branches: 5, users: 5 },
        branchIds: (g.branchIds ?? []).map((i) => branches[Number(i)]!),
        startsAt: new Date(Date.now() - 30 * DAY),
        endsAt: new Date(Date.now() + 10 * DAY),
        status: g.status,
        createdBy: 'system',
      },
    });
  }
  invalidateEntitlements(clinic.id);
  return { id: clinic.id, branches, cookie: await s.plainSession(clinic.owner.id, clinic.id) };
}
const get = (cookie: string, query = '') => s.client(cookie, 'GET', `/api/switcher${query}`);

describe('GET /api/switcher', () => {
  it('needs a session', async () => {
    const res = await s.ck.k.app.inject({ method: 'GET', url: '/api/switcher' });
    expect(res.statusCode).toBe(401);
  });

  it('lists only products with an open access, with names', async () => {
    const c = await clinicWith(
      [
        { product: 'medical', status: 'active' },
        { product: 'education', status: 'closed' },
      ],
      ['Main', 'Annex'],
    );
    const body = (await get(c.cookie)).json();
    expect(body.products.map((p: { code: string }) => p.code)).toEqual(['medical']);
    expect(body.products[0].name).toBeTruthy();
    expect(body.branches.map((b: { name: string }) => b.name).sort()).toEqual(['Annex', 'Main']);
    // The cabinet data is filtered by branch (ADR 0030): the oldest branch is selected by default.
    expect(body.selected).toEqual({ productCode: 'medical', branchId: c.branches[0] });
  });

  it('keeps a suspended access (view only) in the list', async () => {
    const c = await clinicWith([{ product: 'medical', status: 'suspended' }]);
    const body = (await get(c.cookie)).json();
    expect(body.products.map((p: { code: string }) => p.code)).toEqual(['medical']);
  });

  it('no access record: the clinic product only, as before', async () => {
    const c = await clinicWith([]);
    const body = (await get(c.cookie)).json();
    expect(body.products.map((p: { code: string }) => p.code)).toEqual(['medical']);
  });

  it('never shows branches of another organization', async () => {
    const a = await clinicWith([{ product: 'medical', status: 'active' }], ['Alpha']);
    const b = await clinicWith([{ product: 'medical', status: 'active' }], ['Beta']);
    const body = (await get(a.cookie)).json();
    expect(JSON.stringify(body)).not.toContain('Beta');
    expect(JSON.stringify(body)).not.toContain(b.branches[0]);
  });

  it('limits branches to those the access covers', async () => {
    const c = await clinicWith(
      [{ product: 'medical', status: 'active', branchIds: ['0'] }],
      ['Covered', 'Other'],
    );
    const body = (await get(c.cookie)).json();
    expect(body.branches.map((b: { name: string }) => b.name)).toEqual(['Covered']);
  });

  it('validates the saved choice: a foreign or unknown id falls back', async () => {
    const a = await clinicWith([{ product: 'medical', status: 'active' }], ['Alpha']);
    const b = await clinicWith([{ product: 'medical', status: 'active' }], ['Beta']);
    const foreign = (await get(a.cookie, `?branch=${b.branches[0]}`)).json();
    expect(foreign.selected.branchId).toBe(a.branches[0]);
    expect(foreign.selected.branchId).not.toBe(b.branches[0]);
    const own = (await get(a.cookie, `?branch=${a.branches[0]}&product=medical`)).json();
    expect(own.selected).toEqual({ productCode: 'medical', branchId: a.branches[0] });
    const badProduct = (await get(a.cookie, '?product=education')).json();
    expect(badProduct.selected.productCode).toBe('medical');
  });

  it('rejects an oversized query value', async () => {
    const c = await clinicWith([{ product: 'medical', status: 'active' }]);
    expect((await get(c.cookie, `?branch=${'x'.repeat(200)}`)).statusCode).toBe(400);
  });

  it('records that are all closed: no products, no branches, nothing selected', async () => {
    const c = await clinicWith([{ product: 'medical', status: 'closed' }], ['Hidden']);
    const body = (await get(c.cookie)).json();
    expect(body).toEqual({
      products: [],
      branches: [],
      selected: { productCode: null, branchId: null },
      truncated: false,
    });
  });

  it('reads the covered branches of the SELECTED product when there are two', async () => {
    const c = await clinicWith(
      [
        { product: 'medical', status: 'active', branchIds: ['0'] },
        { product: 'education', status: 'trial', branchIds: ['1'] },
      ],
      ['First', 'Second'],
    );
    const med = (await get(c.cookie, '?product=medical')).json();
    expect(med.branches.map((b: { name: string }) => b.name)).toEqual(['First']);
    const edu = (await get(c.cookie, '?product=education')).json();
    expect(edu.branches.map((b: { name: string }) => b.name)).toEqual(['Second']);
  });

  it('a covered id of a foreign or missing branch shows nothing', async () => {
    const other = await clinicWith([{ product: 'medical', status: 'active' }], ['Foreign']);
    const c = await clinicWith([{ product: 'medical', status: 'active' }], ['Own']);
    await s.ck.k.db.entitlement.updateMany({
      where: { organizationId: c.id },
      data: { branchIds: [other.branches[0]!, 'gone-branch'] },
    });
    invalidateEntitlements(c.id);
    const body = (await get(c.cookie)).json();
    expect(body.branches).toEqual([]);
    expect(JSON.stringify(body)).not.toContain('Foreign');
  });

  it('a selected branch outside the covered ones falls back', async () => {
    const c = await clinicWith(
      [{ product: 'medical', status: 'active', branchIds: ['0'] }],
      ['Covered', 'Other'],
    );
    const body = (await get(c.cookie, `?branch=${c.branches[1]}`)).json();
    expect(body.selected.branchId).toBe(c.branches[0]);
  });

  it('selects the oldest branch by default and an organization without branches none', async () => {
    const c = await clinicWith([{ product: 'medical', status: 'active' }], ['Zeta', 'Alpha']);
    // Listed by name, defaulted by age: Zeta was created first.
    const body = (await get(c.cookie)).json();
    expect(body.branches.map((b: { name: string }) => b.name)).toEqual(['Alpha', 'Zeta']);
    expect(body.selected.branchId).toBe(c.branches[0]);
    const none = await clinicWith([{ product: 'medical', status: 'active' }]);
    expect((await get(none.cookie)).json().selected.branchId).toBeNull();
  });

  it('the default branch is the oldest one the access covers', async () => {
    const c = await clinicWith(
      [{ product: 'medical', status: 'active', branchIds: ['1'] }],
      ['Old', 'Covered'],
    );
    const body = (await get(c.cookie)).json();
    expect(body.selected.branchId).toBe(c.branches[1]);
  });

  it('works for an editor and a viewer', async () => {
    const c = await clinicWith([{ product: 'medical', status: 'active' }], ['One']);
    for (const role of ['editor', 'viewer'] as const) {
      const user = await s.ck.k.db.user.create({
        data: {
          organizationId: c.id,
          login: `swtch-${role}-${Date.now().toString(36)}`,
          name: role,
          role,
          passwordHash: 'argon-hash-never-returned',
        },
      });
      const cookie = await s.plainSession(user.id, c.id);
      expect((await get(cookie)).statusCode).toBe(200);
    }
  });

  it('works in a support session and shows only that organization', async () => {
    const c = await clinicWith([{ product: 'medical', status: 'active' }], ['Mine']);
    const other = await clinicWith([{ product: 'medical', status: 'active' }], ['Theirs']);
    const cookie = await s.enter(c.id);
    const body = (await get(cookie)).json();
    expect(body.branches.map((b: { name: string }) => b.name)).toEqual(['Mine']);
    expect(JSON.stringify(body)).not.toContain(other.branches[0]);
  });

  it('bounds the list and says so', async () => {
    const c = await clinicWith([{ product: 'medical', status: 'active' }]);
    await s.ck.k.db.branch.createMany({
      data: Array.from({ length: MAX_BRANCHES + 1 }, (_, i) => ({
        organizationId: c.id,
        name: `B${String(i).padStart(3, '0')}`,
      })),
    });
    const body = (await get(c.cookie)).json();
    expect(body.branches).toHaveLength(MAX_BRANCHES);
    expect(body.truncated).toBe(true);
  }, 30_000);

  it('works in a suspended (view only) cabinet', async () => {
    const c = await clinicWith([{ product: 'medical', status: 'suspended' }], ['One']);
    expect((await get(c.cookie)).statusCode).toBe(200);
  });
});
