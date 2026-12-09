// ДП-2, ДП-3, ДП-8, ДП-11, СА-15, СА-16: grant, status change and extension of an access.
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { invalidateEntitlements } from '../entitlements/index.js';
import { errCode } from '../test-kit.js';
import { makeClientsKit, type ClientsKit } from './test-support.js';

vi.mock('../entitlements/index.js', async (original) => ({
  ...(await original<typeof import('../entitlements/index.js')>()),
  invalidateEntitlements: vi.fn(),
}));

let kit: ClientsKit;
beforeAll(async () => {
  kit = await makeClientsKit('paccess');
}, 600_000);
afterAll(async () => {
  await kit.close();
});
beforeEach(() => vi.mocked(invalidateEntitlements).mockClear());

const owner = () => kit.as('owner');
const grantBody = (over: object = {}) => ({
  productCode: 'medical',
  planId: null,
  kind: 'subscription',
  status: 'active',
  startsOn: '2026-12-08',
  endsOn: '2027-01-31',
  limits: { screens: 3, branches: 1, users: 5 },
  options: ['queue'],
  branchIds: [],
  priceKop: 49_000,
  discountPct: 10,
  note: 'договір 12',
  reason: 'signed',
  ...over,
});
const grant = (id: string, over: object = {}) =>
  owner()('POST', `/clients/${id}/entitlements`, grantBody(over));
async function granted(over: object = {}) {
  const id = await kit.client();
  const res = await grant(id, over);
  if (res.statusCode !== 201) throw new Error(res.body);
  return { id, eid: res.json().id as string };
}
const row = (eid: string) => kit.k.db.entitlement.findUniqueOrThrow({ where: { id: eid } });
const access = async (id: string, eid: string) =>
  (await owner()('GET', `/clients/${id}`))
    .json()
    .accesses.find((a: { id: string }) => a.id === eid);
const journal = (organizationId: string, action: string) =>
  kit.k.db.auditLog.findMany({
    where: { organizationId, actorType: 'platform', action },
    orderBy: { createdAt: 'asc' },
  });
const entitlementCount = (organizationId: string) =>
  kit.k.db.entitlement.count({ where: { organizationId } });

describe('grant', () => {
  it('stores Kyiv days, copies the values and writes the journal', async () => {
    const { id, eid } = await granted();
    expect(await row(eid)).toMatchObject({
      organizationId: id,
      startsAt: new Date('2026-12-07T22:00:00.000Z'),
      endsAt: new Date('2027-01-31T21:59:59.999Z'),
      limits: { screens: 3, branches: 1, users: 5 },
      options: ['queue'],
      priceKop: 49_000,
      discountPct: 10,
      status: 'active',
      kind: 'subscription',
    });
    expect((await row(eid)).createdBy).not.toBe('system');
    expect(await access(id, eid)).toMatchObject({
      productName: 'МедТабло',
      startsOn: '2026-12-08',
      endsOn: '2027-01-31',
      note: 'договір 12',
    });
    expect(invalidateEntitlements).toHaveBeenCalledWith(id);
    const [log] = await journal(id, 'entitlement.grant');
    expect(log).toMatchObject({
      entity: 'entitlement',
      entityId: eid,
      reason: 'signed',
      before: null,
      after: { status: 'active', endsOn: '2027-01-31', priceKop: 49_000 },
    });
  });

  it('accepts a plan, branches of the client, operators and no subscription', async () => {
    const id = await kit.client();
    const branch = await kit.k.db.branch.create({ data: { organizationId: id, name: 'B' } });
    const plan = await kit.k.db.plan.upsert({
      where: { id: 'plan_test_access' },
      update: {},
      create: {
        id: 'plan_test_access',
        name: 'Тестовий',
        productCodes: ['medical'],
        priceKind: 'per_org',
        period: 'month',
        priceKop: 100,
        limits: { screens: 1, branches: 1, users: 1 },
      },
    });
    const res = await grant(id, {
      planId: plan.id,
      kind: 'no_subscription',
      endsOn: null,
      branchIds: [branch.id],
      limits: { screens: 1, branches: 1, users: 1, operators: 2 },
    });
    expect(res.statusCode).toBe(201);
    const eid = res.json().id as string;
    expect(await row(eid)).toMatchObject({ endsAt: null, branchIds: [branch.id] });
    expect(await access(id, eid)).toMatchObject({
      kind: 'no_subscription',
      endsOn: null,
      planName: 'Тестовий',
      limits: { operators: 2 },
    });
    await kit.k.db.entitlement.delete({ where: { id: eid } });
    await kit.k.db.plan.delete({ where: { id: plan.id } });
  });

  it('refuses a branch of another client', async () => {
    const [id, other] = [await kit.client(), await kit.client()];
    const foreign = await kit.k.db.branch.create({ data: { organizationId: other, name: 'F' } });
    const res = await grant(id, { branchIds: [foreign.id] });
    expect([res.statusCode, errCode(res)]).toEqual([400, 'unknown_branch']);
    expect(await entitlementCount(id)).toBe(0);
    expect(await journal(id, 'entitlement.grant')).toEqual([]);
    expect(invalidateEntitlements).not.toHaveBeenCalled();
  });

  it('refuses a product that is not on sale, an unknown product and an unknown plan', async () => {
    const id = await kit.client();
    expect(errCode(await grant(id, { productCode: 'sport' }))).toBe('product_not_on_sale');
    expect(errCode(await grant(id, { productCode: 'nope' }))).toBe('product_not_on_sale');
    expect(errCode(await grant(id, { planId: 'nope' }))).toBe('unknown_plan');
    expect(await entitlementCount(id)).toBe(0);
  });

  it('allows one open access per product; a closed one does not block', async () => {
    const { id, eid } = await granted();
    const again = await grant(id);
    expect([again.statusCode, errCode(again)]).toEqual([409, 'access_exists']);
    await kit.k.db.entitlement.update({ where: { id: eid }, data: { status: 'closed' } });
    expect((await grant(id)).statusCode).toBe(201);
    expect(await entitlementCount(id)).toBe(2);
  });

  it('404 for an unknown client', async () => {
    expect((await grant('nope')).statusCode).toBe(404);
  });

  it.each<[string, object]>([
    ['no reason', { reason: undefined }],
    ['blank reason', { reason: ' ' }],
    ['end before start', { startsOn: '2027-02-01', endsOn: '2027-01-31' }],
    ['end in the past', { startsOn: '2026-01-01', endsOn: '2026-12-07' }],
    ['subscription without end', { endsOn: null }],
    ['no subscription with end', { kind: 'no_subscription' }],
    ['trial without subscription', { kind: 'no_subscription', endsOn: null, status: 'trial' }],
    ['granted as suspended', { status: 'suspended' }],
    ['wrong date', { endsOn: '2027-02-30' }],
    ['negative limit', { limits: { screens: -1, branches: 1, users: 1 } }],
    ['missing limit', { limits: { screens: 1, users: 1 } }],
    ['unknown option', { options: ['video'] }],
    ['fraction of a kopiyka', { priceKop: 1.5 }],
    ['negative price', { priceKop: -1 }],
    ['price over int4', { priceKop: 3_000_000_000 }],
    ['discount 101', { discountPct: 101 }],
    ['client id in body', { organizationId: 'x' }],
  ])('400: %s', async (_name, over) => {
    const id = await kit.client();
    expect((await grant(id, over)).statusCode).toBe(400);
    expect(await entitlementCount(id)).toBe(0);
  });
});

describe('status change', () => {
  const change = (id: string, eid: string, status: string, reason: string | null = 'debt') =>
    kit.as('manager')('POST', `/clients/${id}/entitlements/${eid}/status`, {
      status,
      ...(reason === null ? {} : { reason }),
    });

  it('changes it with before and after; closed is final', async () => {
    const { id, eid } = await granted();
    for (const status of ['suspended', 'past_due', 'trial', 'active', 'closed']) {
      expect((await change(id, eid, status)).statusCode).toBe(200);
      expect((await row(eid)).status).toBe(status);
    }
    expect(invalidateEntitlements).toHaveBeenCalledTimes(6);
    const rows = await journal(id, 'entitlement.status');
    expect(rows[0]).toMatchObject({
      reason: 'debt',
      before: { status: 'active' },
      after: { status: 'suspended' },
    });
    expect(rows).toHaveLength(5);
    const back = await change(id, eid, 'active');
    expect([back.statusCode, errCode(back)]).toEqual([409, 'entitlement_closed_final']);
  });

  it('refuses a manual return to a status the job would undo, and says to extend first', async () => {
    const { id, eid } = await granted();
    // The kit clock is 2026-12-08: an end in November is in the past, 7 days of grace long gone.
    await kit.k.db.entitlement.update({
      where: { id: eid },
      data: {
        startsAt: new Date('2026-01-01T00:00:00Z'),
        endsAt: new Date('2026-11-10T21:59:59Z'),
      },
    });
    await kit.k.db.entitlement.update({ where: { id: eid }, data: { status: 'suspended' } });
    for (const status of ['active', 'trial', 'past_due']) {
      const res = await change(id, eid, status);
      expect([status, res.statusCode, errCode(res)]).toEqual([status, 409, 'end_in_past']);
      expect(res.json().error.message).toMatch(/продовжте строк/);
    }
    expect((await row(eid)).status).toBe('suspended');
    // Staying at or going to a later status is fine; so is closing.
    expect((await change(id, eid, 'closed')).statusCode).toBe(200);
  });

  it('allows past_due on an access that ended yesterday (inside the grace period)', async () => {
    const { id, eid } = await granted();
    await kit.k.db.entitlement.update({
      where: { id: eid },
      data: {
        startsAt: new Date('2026-01-01T00:00:00Z'),
        endsAt: new Date('2026-12-07T21:59:59Z'),
        status: 'suspended',
      },
    });
    expect((await change(id, eid, 'past_due')).statusCode).toBe(200);
    // An active status on an expired access is refused: the job would move it back at once.
    expect(errCode(await change(id, eid, 'active'))).toBe('end_in_past');
  });

  it('closed is final: no manual change reopens it, a returning client gets a NEW access', async () => {
    const { id, eid } = await granted();
    expect((await change(id, eid, 'closed')).statusCode).toBe(200);
    for (const status of ['trial', 'active', 'past_due', 'suspended']) {
      const res = await change(id, eid, status);
      expect([status, res.statusCode, errCode(res)]).toEqual([
        status,
        409,
        'entitlement_closed_final',
      ]);
    }
    const extended = await owner()('POST', `/clients/${id}/entitlements/${eid}/extend`, {
      currentEndsAt: (await row(eid)).endsAt?.toISOString(),
      reason: 'paid by invoice',
      months: 1,
    });
    expect(errCode(extended)).toBe('entitlement_closed_final');
    expect((await row(eid)).status).toBe('closed');
    const again = await grant(id);
    expect(again.statusCode).toBe(201);
    expect(again.json().id).not.toBe(eid);
    expect((await row(eid)).status).toBe('closed');
    expect(await entitlementCount(id)).toBe(2);
  });

  it('refuses no reason, the same status and past_due without a term', async () => {
    const { id, eid } = await granted({ kind: 'no_subscription', endsOn: null });
    expect((await change(id, eid, 'suspended', null)).statusCode).toBe(400);
    expect((await change(id, eid, 'suspended', '  ')).statusCode).toBe(400);
    expect(errCode(await change(id, eid, 'active'))).toBe('status_unchanged');
    expect(errCode(await change(id, eid, 'past_due'))).toBe('status_needs_term');
    expect(errCode(await change(id, eid, 'trial'))).toBe('status_needs_term');
    expect((await row(eid)).status).toBe('active');
    expect(await journal(id, 'entitlement.status')).toEqual([]);
  });

  it('does not touch the access of another client', async () => {
    const mine = await granted();
    const theirs = await granted();
    expect((await change(mine.id, theirs.eid, 'closed')).statusCode).toBe(404);
    expect((await row(theirs.eid)).status).toBe('active');
  });
});

describe('extension', () => {
  const extend = async (
    id: string,
    eid: string,
    body: object,
    current?: string | null,
  ): Promise<LightMyRequestResponse> =>
    owner()('POST', `/clients/${id}/entitlements/${eid}/extend`, {
      currentEndsAt: current === undefined ? (await row(eid)).endsAt?.toISOString() : current,
      reason: 'paid by invoice',
      ...body,
    });

  it.each([
    [1, '2027-02-28'],
    [3, '2027-04-30'],
    [6, '2027-07-31'],
    [12, '2028-01-31'],
  ])('+%i months from a current end in the future', async (months, endsOn) => {
    const { id, eid } = await granted();
    const res = await extend(id, eid, { months });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ endsOn });
    expect((await access(id, eid)).endsOn).toBe(endsOn);
  });

  it('counts from today when the access has expired, and becomes active', async () => {
    const { id, eid } = await granted();
    await kit.k.db.entitlement.update({
      where: { id: eid },
      data: {
        startsAt: new Date('2026-01-01T00:00:00Z'),
        endsAt: new Date('2026-10-31T21:59:59.999Z'),
        status: 'suspended',
      },
    });
    const res = await extend(id, eid, { months: 1 });
    expect(res.json()).toEqual({ endsOn: '2027-01-08' });
    expect(await row(eid)).toMatchObject({
      status: 'active',
      endsAt: new Date('2027-01-08T21:59:59.999Z'),
    });
    expect(invalidateEntitlements).toHaveBeenCalledWith(id);
    const [log] = await journal(id, 'entitlement.extend');
    expect(log).toMatchObject({
      entityId: eid,
      reason: 'paid by invoice',
      before: { status: 'suspended', endsOn: '2026-10-31' },
      after: { status: 'active', endsOn: '2027-01-08' },
    });
  });

  it('takes an own date that is later than the base', async () => {
    const { id, eid } = await granted();
    const early = await extend(id, eid, { until: '2027-01-31' });
    expect([early.statusCode, errCode(early)]).toEqual([400, 'date_not_later']);
    expect((await extend(id, eid, { until: '2027-06-15' })).json()).toEqual({
      endsOn: '2027-06-15',
    });
  });

  it('does not extend twice from the same screen', async () => {
    const { id, eid } = await granted();
    const seen = (await row(eid)).endsAt!.toISOString();
    const results = await Promise.all([
      extend(id, eid, { months: 1 }, seen),
      extend(id, eid, { months: 1 }, seen),
    ]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect((await access(id, eid)).endsOn).toBe('2027-02-28');
    expect(await journal(id, 'entitlement.extend')).toHaveLength(1);
  });

  it('refuses a closed access and one without a subscription', async () => {
    const closed = await granted();
    await kit.k.db.entitlement.update({ where: { id: closed.eid }, data: { status: 'closed' } });
    expect(errCode(await extend(closed.id, closed.eid, { months: 1 }))).toBe(
      'entitlement_closed_final',
    );
    const forever = await granted({ kind: 'no_subscription', endsOn: null });
    const res = await extend(forever.id, forever.eid, { months: 1 }, '2027-01-01T00:00:00.000Z');
    expect([res.statusCode, errCode(res)]).toEqual([409, 'no_term']);
    expect((await row(forever.eid)).endsAt).toBeNull();
  });

  it.each<[string, object]>([
    ['no comment', { months: 1, reason: undefined }],
    ['blank comment', { months: 1, reason: '  ' }],
    ['two months', { months: 2 }],
    ['no period', {}],
    ['period and date', { months: 1, until: '2028-01-01' }],
    ['wrong date', { until: '2027-04-31' }],
  ])('400: %s', async (_name, body) => {
    const { id, eid } = await granted();
    expect((await extend(id, eid, body)).statusCode).toBe(400);
    expect((await access(id, eid)).endsOn).toBe('2027-01-31');
  });

  it('does not extend the access of another client', async () => {
    const mine = await granted();
    const theirs = await granted();
    expect((await extend(mine.id, theirs.eid, { months: 1 })).statusCode).toBe(404);
  });
});

it('a change without its journal row does not happen', async () => {
  const { id, eid } = await granted();
  vi.mocked(invalidateEntitlements).mockClear();
  await kit.k.db.$executeRawUnsafe(
    `CREATE FUNCTION paccess_fail() RETURNS trigger LANGUAGE plpgsql AS $$
     BEGIN IF NEW."reason" = 'paccess-fail' THEN RAISE EXCEPTION 'no journal'; END IF; RETURN NEW; END $$`,
  );
  await kit.k.db.$executeRawUnsafe(
    'CREATE TRIGGER paccess_fail BEFORE INSERT ON "AuditLog" FOR EACH ROW EXECUTE FUNCTION paccess_fail()',
  );
  try {
    const res = await owner()('POST', `/clients/${id}/entitlements/${eid}/status`, {
      status: 'closed',
      reason: 'paccess-fail',
    });
    expect(res.statusCode).toBe(500);
    expect((await row(eid)).status).toBe('active');
    expect(invalidateEntitlements).not.toHaveBeenCalled();
  } finally {
    await kit.k.db.$executeRawUnsafe('DROP TRIGGER paccess_fail ON "AuditLog"');
    await kit.k.db.$executeRawUnsafe('DROP FUNCTION paccess_fail()');
  }
});
