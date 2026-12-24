// The template constructor of the cabinet (ADR 0055) asks the server for nothing new: it relies on `PATCH
// /api/screens/:id` clearing the targets of the other templates in the same write, keeping the target when the same
// template is saved again, refusing "all" to a branch-limited account and refusing a product without access.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { purgeAuditLog } from '../../../../tests/support/purge-platform-audit.js';
import { invalidateEntitlements } from '../platform/entitlements/index.js';
import { errCode, makeKit, type Kit } from './test-kit.js';

let k: Kit;
type Json = Record<string, unknown>;
const both = () => ({ organizationId: { in: [k.ids.org, k.ids.other] } });
const PRODUCTS = ['education', 'sport', 'culture', 'transport'] as const;
type Product = (typeof PRODUCTS)[number];

async function grant(
  organizationId: string,
  productCode: Product,
  status: 'active' | 'suspended' | 'closed' = 'active',
  branchIds: string[] = [],
) {
  await k.db.entitlement.deleteMany({ where: { organizationId, productCode } });
  await k.db.entitlement.create({
    data: {
      organizationId,
      productCode,
      limits: { screens: 5, branches: 3, users: 5 },
      startsAt: new Date('2026-01-01T00:00:00Z'),
      endsAt: new Date('2100-01-01T00:00:00Z'),
      status,
      branchIds,
      createdBy: 'test',
    },
  });
  invalidateEntitlements(organizationId);
  k.app.changes.versions.bump(organizationId);
}

interface Targets {
  eduGroupId: string;
  sportVenueId: string;
  cultureVenueId: string;
  transportStopId: string;
}
const FIELD = {
  education: 'eduGroupId',
  sport: 'sportVenueId',
  culture: 'cultureVenueId',
  transport: 'transportStopId',
} as const satisfies Record<Product, keyof Targets>;

async function makeTargets(organizationId: string, branchId?: string, tag = ''): Promise<Targets> {
  const base = { organizationId, ...(branchId ? { branchId } : {}) };
  const [g, s, c, t] = await Promise.all([
    k.db.eduGroup.create({ data: { ...base, name: `5-А${tag}` } }),
    k.db.sportVenue.create({ data: { ...base, name: `Басейн${tag}` } }),
    k.db.cultureVenue.create({ data: { ...base, name: `Велика сцена${tag}` } }),
    k.db.transportStop.create({ data: { ...base, name: `Автовокзал${tag}` } }),
  ]);
  return { eduGroupId: g.id, sportVenueId: s.id, cultureVenueId: c.id, transportStopId: t.id };
}

const patch = (id: string, who: string, body: Json) =>
  k.call('PATCH', `/api/screens/${id}`, who, body);
const row = (id: string) =>
  k.db.screen.findFirstOrThrow({
    where: { id },
    select: {
      template: true,
      eduGroupId: true,
      sportVenueId: true,
      cultureVenueId: true,
      transportStopId: true,
    },
  });
const NONE = { eduGroupId: null, sportVenueId: null, cultureVenueId: null, transportStopId: null };

async function wipe() {
  k.app.changes.versions.bump(k.ids.org);
  await k.db.screen.deleteMany({ where: both() });
  await k.db.eduGroup.deleteMany({ where: both() });
  await k.db.sportVenue.deleteMany({ where: both() });
  await k.db.cultureVenue.deleteMany({ where: both() });
  await k.db.transportStop.deleteMany({ where: both() });
  await k.db.floor.deleteMany({ where: both() });
  await k.db.branch.deleteMany({ where: both() });
}

beforeAll(async () => {
  k = await makeKit({ prefix: 'tplswitch' });
}, 600_000);
afterAll(async () => {
  await wipe();
  await k.db.entitlement.deleteMany({ where: both() });
  await purgeAuditLog(k.db, [k.ids.org, k.ids.other]);
  await k.close();
});
beforeEach(async () => {
  await wipe();
  for (const p of PRODUCTS) await grant(k.ids.org, p);
});
afterEach(async () => {
  await k.db.user.updateMany({ where: { login: 'tplswitch-editor' }, data: { branchIds: [] } });
});

describe('a change of the template', () => {
  it('clears the targets of every other template in the same request, all the way round', async () => {
    const t = await makeTargets(k.ids.org);
    const s = await k.pairScreen('Табло');
    let before: string | null = null;
    for (const p of PRODUCTS) {
      const r = await patch(s.id, 'admin', { template: p, [FIELD[p]]: t[FIELD[p]] });
      expect(r.statusCode, r.body).toBe(200);
      const body = r.json() as Json;
      for (const q of PRODUCTS) {
        expect(body[FIELD[q]] ?? null, `${before} -> ${p}: ${FIELD[q]}`).toBe(
          q === p ? t[FIELD[q]] : null,
        );
      }
      // The database agrees with the answer: only the new target is left.
      expect(await row(s.id)).toEqual({ ...NONE, template: p, [FIELD[p]]: t[FIELD[p]] });
      before = p;
    }
    const back = await patch(s.id, 'admin', { template: 'medical' });
    expect(back.statusCode).toBe(200);
    expect(await row(s.id)).toEqual({ ...NONE, template: 'medical' });
  });

  it('a target of another template is refused (400), nothing is written', async () => {
    const t = await makeTargets(k.ids.org);
    const s = await k.pairScreen('Табло');
    const r = await patch(s.id, 'admin', { template: 'sport', transportStopId: t.transportStopId });
    expect(r.statusCode).toBe(400);
    expect(await row(s.id)).toEqual({ ...NONE, template: 'medical' });
  });

  it('saving the same template again keeps the target; so does a change of the name only', async () => {
    const t = await makeTargets(k.ids.org);
    const s = await k.pairScreen('Табло');
    expect(
      (await patch(s.id, 'admin', { template: 'sport', sportVenueId: t.sportVenueId })).statusCode,
    ).toBe(200);
    expect((await patch(s.id, 'admin', { template: 'sport' })).statusCode).toBe(200);
    expect(await row(s.id)).toEqual({ ...NONE, template: 'sport', sportVenueId: t.sportVenueId });
    expect((await patch(s.id, 'admin', { name: 'Нова назва' })).statusCode).toBe(200);
    expect(await row(s.id)).toEqual({ ...NONE, template: 'sport', sportVenueId: t.sportVenueId });
  });

  it('a choice of "all" (null) of the same template drops the target', async () => {
    const t = await makeTargets(k.ids.org);
    const s = await k.pairScreen('Табло');
    await patch(s.id, 'admin', { template: 'culture', cultureVenueId: t.cultureVenueId });
    const r = await patch(s.id, 'admin', { template: 'culture', cultureVenueId: null });
    expect(r.statusCode).toBe(200);
    expect(await row(s.id)).toEqual({ ...NONE, template: 'culture' });
  });
});

describe('who may and what the access says', () => {
  it('a viewer cannot change the template', async () => {
    const s = await k.pairScreen('Табло');
    const r = await patch(s.id, 'viewer', { template: 'sport' });
    expect(r.statusCode).toBe(403);
    expect((await row(s.id)).template).toBe('medical');
  });

  it('a closed or suspended product refuses the template and its target; the medical board stays reachable', async () => {
    const t = await makeTargets(k.ids.org);
    const s = await k.pairScreen('Табло');
    expect(
      (await patch(s.id, 'admin', { template: 'sport', sportVenueId: t.sportVenueId })).statusCode,
    ).toBe(200);

    await grant(k.ids.org, 'sport', 'closed');
    for (const body of [
      { template: 'sport' },
      { template: 'sport', sportVenueId: t.sportVenueId },
    ]) {
      const r = await patch(s.id, 'admin', body);
      expect([r.statusCode, errCode(r)]).toEqual([403, 'access_closed']);
    }
    // Another template of a closed product is refused too, and the screen keeps what it had.
    await grant(k.ids.org, 'transport', 'suspended');
    const sus = await patch(s.id, 'admin', {
      template: 'transport',
      transportStopId: t.transportStopId,
    });
    expect([sus.statusCode, errCode(sus)]).toEqual([403, 'access_suspended']);
    expect(await row(s.id)).toEqual({ ...NONE, template: 'sport', sportVenueId: t.sportVenueId });
    // The way out is open: the medical board, and an open product.
    expect(
      (await patch(s.id, 'admin', { template: 'culture', cultureVenueId: t.cultureVenueId }))
        .statusCode,
    ).toBe(200);
    expect((await patch(s.id, 'admin', { template: 'medical' })).statusCode).toBe(200);
  });

  it('a product without any access is "not available"', async () => {
    const s = await k.pairScreen('Табло');
    await k.db.entitlement.deleteMany({
      where: { organizationId: k.ids.org, productCode: 'culture' },
    });
    invalidateEntitlements(k.ids.org);
    const r = await patch(s.id, 'admin', { template: 'culture' });
    expect([r.statusCode, errCode(r)]).toEqual([403, 'product_not_available']);
  });
});

describe('another clinic, another branch', () => {
  it('a screen, a group, a hall or a stop of another clinic is "not found"', async () => {
    const mine = await makeTargets(k.ids.org);
    const theirs = await makeTargets(k.ids.other);
    for (const p of PRODUCTS) await grant(k.ids.other, p);
    const s = await k.pairScreen('Табло');
    const foreignScreen = await patch(s.id, 'other', { name: 'Чужий' });
    expect([foreignScreen.statusCode, errCode(foreignScreen)]).toEqual([404, 'not_found']);
    const codes = {
      education: 'group_not_found',
      sport: 'venue_not_found',
      culture: 'venue_not_found',
      transport: 'stop_not_found',
    } as const;
    for (const p of PRODUCTS) {
      const r = await patch(s.id, 'admin', { template: p, [FIELD[p]]: theirs[FIELD[p]] });
      expect([r.statusCode, errCode(r)], p).toEqual([404, codes[p]]);
    }
    expect(await row(s.id)).toEqual({ ...NONE, template: 'medical' });
    expect(mine.sportVenueId).not.toBe(theirs.sportVenueId);
  });

  it('a branch-limited account never binds "all", and a target of a foreign branch is "not found"', async () => {
    const [b1, b2] = await Promise.all(
      ['К1', 'К2'].map((name) => k.db.branch.create({ data: { organizationId: k.ids.org, name } })),
    );
    const mine = await makeTargets(k.ids.org, b1!.id, ' К1');
    const foreign = await makeTargets(k.ids.org, b2!.id, ' К2');
    const floor = await k.db.floor.create({
      data: { organizationId: k.ids.org, branchId: b1!.id, number: 7, name: '7', shelter: '' },
    });
    const s = await k.pairScreen('Обмежений', floor.id);
    await k.db.user.updateMany({
      where: { login: 'tplswitch-editor' },
      data: { branchIds: [b1!.id] },
    });
    await k.login('editor');
    const codes = {
      education: 'group_not_found',
      sport: 'venue_not_found',
      culture: 'venue_not_found',
      transport: 'stop_not_found',
    } as const;
    for (const p of PRODUCTS) {
      const all = await patch(s.id, 'editor', { template: p });
      expect([all.statusCode, errCode(all)], `${p}: all`).toEqual([403, 'branch_forbidden']);
      const nul = await patch(s.id, 'editor', { template: p, [FIELD[p]]: null });
      expect([nul.statusCode, errCode(nul)], `${p}: null`).toEqual([403, 'branch_forbidden']);
      const other = await patch(s.id, 'editor', { template: p, [FIELD[p]]: foreign[FIELD[p]] });
      expect([other.statusCode, errCode(other)], `${p}: foreign`).toEqual([404, codes[p]]);
      const own = await patch(s.id, 'editor', { template: p, [FIELD[p]]: mine[FIELD[p]] });
      expect(own.statusCode, `${p}: own`).toBe(200);
    }
    expect(await row(s.id)).toEqual({
      ...NONE,
      template: 'transport',
      transportStopId: mine.transportStopId,
    });
  });
});

describe('the branches of the tariff (S1 of ADR 0055)', () => {
  async function twoBranches() {
    const b1 = await k.db.branch.create({ data: { organizationId: k.ids.org, name: 'Б1' } });
    await new Promise((r) => setTimeout(r, 15));
    const b2 = await k.db.branch.create({ data: { organizationId: k.ids.org, name: 'Б2' } });
    return { b1, b2 };
  }

  it('a tariff of branch B2 refuses a screen of B1 and a screen without a branch (= the first one), allows B2', async () => {
    const { b1, b2 } = await twoBranches();
    await grant(k.ids.org, 'sport', 'active', [b2.id]);
    const onB1 = await k.pairScreen('Б1');
    const none = await k.pairScreen('Без філії');
    const onB2 = await k.pairScreen('Б2');
    await k.db.screen.update({ where: { id: onB1.id }, data: { branchId: b1.id } });
    await k.db.screen.update({ where: { id: onB2.id }, data: { branchId: b2.id } });
    for (const id of [onB1.id, none.id]) {
      for (const body of [{ template: 'sport' }, { template: 'sport', sportVenueId: null }]) {
        const r = await patch(id, 'editor', body);
        expect([r.statusCode, errCode(r)], JSON.stringify(body)).toEqual([
          403,
          'branch_not_allowed',
        ]);
      }
      expect((await row(id)).template).toBe('medical');
    }
    expect((await patch(onB2.id, 'editor', { template: 'sport' })).statusCode).toBe(200);
  });

  it('a target of a branch outside the tariff is refused even on an allowed screen', async () => {
    const { b1, b2 } = await twoBranches();
    await grant(k.ids.org, 'sport', 'active', [b2.id]);
    const venue = await k.db.sportVenue.create({
      data: { organizationId: k.ids.org, branchId: b1.id, name: 'Басейн Б1' },
    });
    const s = await k.pairScreen('Б2');
    await k.db.screen.update({ where: { id: s.id }, data: { branchId: b2.id } });
    const r = await patch(s.id, 'editor', { template: 'sport', sportVenueId: venue.id });
    expect([r.statusCode, errCode(r)]).toEqual([403, 'branch_not_allowed']);
  });

  it('a tariff without branches (all) changes nothing', async () => {
    await twoBranches();
    const s = await k.pairScreen('Будь-який');
    expect((await patch(s.id, 'editor', { template: 'sport' })).statusCode).toBe(200);
  });
});

describe('the medical board stays behind the medical access (S2)', () => {
  it('a suspended medical access refuses even the way back to the medical template', async () => {
    const t = await makeTargets(k.ids.org);
    const s = await k.pairScreen('Табло');
    await patch(s.id, 'admin', { template: 'sport', sportVenueId: t.sportVenueId });
    await k.db.entitlement.create({
      data: {
        organizationId: k.ids.org,
        productCode: 'medical',
        limits: { screens: 5, branches: 3, users: 5 },
        startsAt: new Date('2026-01-01T00:00:00Z'),
        endsAt: new Date('2100-01-01T00:00:00Z'),
        status: 'suspended',
        createdBy: 'test',
      },
    });
    invalidateEntitlements(k.ids.org);
    const r = await patch(s.id, 'admin', { template: 'medical' });
    expect([r.statusCode, errCode(r)]).toEqual([403, 'access_suspended']);
    expect((await row(s.id)).template).toBe('sport');
    await k.db.entitlement.deleteMany({
      where: { organizationId: k.ids.org, productCode: 'medical' },
    });
    invalidateEntitlements(k.ids.org);
  });
});
