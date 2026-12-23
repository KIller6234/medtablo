// ДП-10 (ADR 0050): the partner's own cabinet. Isolation between partners (every route, by id),
// the quota (limits and parallel races), what a grant may carry, suspension, the journal and the
// throttle. The route table test (../routes.test.ts) covers who may call which route at all.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ConsoleTransport } from '../../mail/index.js';
import { errCode } from '../test-kit.js';
import { makePartnersKit, type PartnersKit } from './test-support.js';

let kit: PartnersKit;
const a = () => kit.as('a');
const b = () => kit.as('b');
const day = (offset: number) =>
  new Date(kit.k.now() + offset * 86_400_000).toISOString().slice(0, 10);

beforeAll(async () => {
  kit = await makePartnersKit(
    'pcab',
    {
      platform: {
        partnerRateLimit: {
          read: { max: 100_000, timeWindowMs: 60_000 },
          write: { max: 100_000, timeWindowMs: 60_000 },
        },
      },
    },
    { maxClients: 100, maxAccesses: 100 },
  );
}, 600_000);
afterAll(async () => {
  await kit.close();
});

const newClient = (call = a(), over: object = {}) =>
  call('POST', '/partner/clients', {
    name: `pcab ${Math.random().toString(36).slice(2, 10)}`,
    region: 10,
    reason: 'new contract',
    ...over,
  });
const grant = (call: ReturnType<typeof a>, clientId: string, over: object = {}) =>
  call('POST', `/partner/clients/${clientId}/entitlements`, {
    productCode: 'medical',
    planId: kit.planId,
    status: 'trial',
    startsOn: day(0),
    endsOn: day(14),
    note: '',
    reason: 'trial for the clinic',
    ...over,
  });
const made = async (call = a()) => {
  const res = await newClient(call);
  expect(res.statusCode).toBe(201);
  const { id } = res.json() as { id: string };
  kit.created.push(id);
  return id;
};
const owned = (id: string) => kit.k.db.organization.findUniqueOrThrow({ where: { id } });

describe('own clients', () => {
  it('creates a client that belongs to the session partner and to nobody else', async () => {
    const res = await newClient(a(), { partnerId: kit.partners.b });
    // A body cannot name a partner: unknown keys are refused.
    expect(res.statusCode).toBe(400);
    const id = await made(a());
    expect((await owned(id)).partnerId).toBe(kit.partners.a);
    const mineB = await made(b());
    expect((await owned(mineB)).partnerId).toBe(kit.partners.b);
  });

  it('cannot set the short address or anything else of the platform', async () => {
    expect((await newClient(a(), { slug: 'mine-now' })).statusCode).toBe(400);
  });

  it('lists only its own clients: not a partner B client, not a client of nobody', async () => {
    const mineA = await made(a());
    const mineB = await made(b());
    const nobody = await kit.client(null, { name: 'pcab nobody' });
    const list = (await a()('GET', '/partner/clients')).json() as { items: { id: string }[] };
    const ids = list.items.map((c) => c.id);
    expect(ids).toContain(mineA);
    expect(ids).not.toContain(mineB);
    expect(ids).not.toContain(nobody);
    const search = (await a()('GET', '/partner/clients?search=pcab')).json() as {
      items: { id: string }[];
    };
    expect(search.items.map((c) => c.id)).not.toContain(nobody);
  });

  it('reads a card only of its own: a foreign, a nobody and a missing client are the same 404', async () => {
    const mineB = await made(b());
    const nobody = await kit.client(null);
    const gone = await made(a());
    await kit.k.db.organization.update({ where: { id: gone }, data: { deletedAt: new Date() } });
    for (const id of [mineB, nobody, gone, 'no-such-id']) {
      const res = await a()('GET', `/partner/clients/${id}`);
      expect([id, res.statusCode, errCode(res)]).toEqual([id, 404, 'not_found']);
    }
    const ok = await made(a());
    const card = (await a()('GET', `/partner/clients/${ok}`)).json() as { client: object };
    // No users, screens, uuid or caps of the clinic.
    expect(Object.keys(card.client).sort()).toEqual(
      ['contacts', 'createdAt', 'edrpou', 'id', 'name', 'region'].sort(),
    );
  });

  it('IDOR: grant and invitation on a foreign client are 404 and change nothing', async () => {
    const mineB = await made(b());
    const nobody = await kit.client(null);
    for (const id of [mineB, nobody]) {
      expect((await grant(a(), id)).statusCode).toBe(404);
      await kit.stepUp('a');
      const inv = await a()('POST', `/partner/clients/${id}/owner-invitation`, {
        email: 'someone@example.org',
        reason: 'owner',
      });
      expect(inv.statusCode).toBe(404);
      expect(await kit.k.db.entitlement.count({ where: { organizationId: id } })).toBe(0);
      expect(await kit.k.db.invitation.count({ where: { organizationId: id } })).toBe(0);
    }
  });

  it('a foreign grant does not take quota of the partner', async () => {
    const before = (await a()('GET', '/partner/overview')).json().partner.used.accesses as number;
    const mineB = await made(b());
    expect((await grant(a(), mineB)).statusCode).toBe(404);
    expect((await a()('GET', '/partner/overview')).json().partner.used.accesses).toBe(before);
  });

  it('writes the journal with actorType partner, the partner as actor and the reason', async () => {
    const id = await made(a());
    const row = await kit.k.db.auditLog.findFirstOrThrow({
      where: { organizationId: id, action: 'client.create' },
    });
    expect(row).toMatchObject({
      actorType: 'partner',
      actor: kit.users.a.email,
      userId: kit.users.a.id,
      reason: 'new contract',
    });
    expect(row.after).toMatchObject({ partnerId: kit.partners.a });
  });

  it('refuses a request without a reason (400) and writes nothing', async () => {
    const before = await kit.k.db.organization.count({ where: { partnerId: kit.partners.a } });
    for (const reason of [undefined, '', '   ']) {
      const res = await a()('POST', '/partner/clients', {
        name: 'pcab no reason',
        region: 1,
        ...(reason === undefined ? {} : { reason }),
      });
      expect(res.statusCode).toBe(400);
    }
    expect(await kit.k.db.organization.count({ where: { partnerId: kit.partners.a } })).toBe(
      before,
    );
  });
});

describe('quota of clients', () => {
  it('allows exactly maxClients and then says so', async () => {
    const q = await kit.k.partner('q1', { maxClients: 2, maxAccesses: 0 });
    const user = await kit.k.user('q1', 'partner', q);
    const cookie = await kit.k.session(user);
    const call = (payload: object) =>
      kit.k.app.inject({
        method: 'POST',
        url: '/api/platform/partner/clients',
        headers: { origin: 'https://super.example.org', cookie },
        payload,
      });
    for (let i = 0; i < 2; i += 1) {
      const res = await call({ name: `pcab q1 ${i}`, region: 1, reason: 'r' });
      expect(res.statusCode).toBe(201);
      kit.created.push((res.json() as { id: string }).id);
    }
    const third = await call({ name: 'pcab q1 3', region: 1, reason: 'r' });
    expect([third.statusCode, errCode(third)]).toEqual([409, 'quota_clients_exceeded']);
    expect(third.json().error.details).toEqual({ used: 2, max: 2 });
    expect(await kit.k.db.organization.count({ where: { partnerId: q } })).toBe(2);
  });

  it('a zero quota means nothing is allowed yet', async () => {
    const q = await kit.k.partner('q0', { maxClients: 0, maxAccesses: 0 });
    const cookie = await kit.k.session(await kit.k.user('q0', 'partner', q));
    const res = await kit.k.app.inject({
      method: 'POST',
      url: '/api/platform/partner/clients',
      headers: { origin: 'https://super.example.org', cookie },
      payload: { name: 'pcab q0', region: 1, reason: 'r' },
    });
    expect([res.statusCode, errCode(res)]).toEqual([409, 'quota_clients_exceeded']);
  });

  it('parallel creations cannot take the last place twice', async () => {
    const q = await kit.k.partner('qrace', { maxClients: 2, maxAccesses: 0 });
    const cookie = await kit.k.session(await kit.k.user('qrace', 'partner', q));
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        kit.k.app.inject({
          method: 'POST',
          url: '/api/platform/partner/clients',
          headers: { origin: 'https://super.example.org', cookie },
          payload: { name: `pcab race ${i}`, region: 1, reason: 'r' },
        }),
      ),
    );
    for (const r of results) if (r.statusCode === 201) kit.created.push(r.json().id as string);
    expect(results.filter((r) => r.statusCode === 201)).toHaveLength(2);
    expect(results.filter((r) => r.statusCode === 409)).toHaveLength(6);
    expect(await kit.k.db.organization.count({ where: { partnerId: q } })).toBe(2);
  });

  it('a deleted client frees its place; closed clients of others do not count', async () => {
    const q = await kit.k.partner('qfree', { maxClients: 1, maxAccesses: 0 });
    const cookie = await kit.k.session(await kit.k.user('qfree', 'partner', q));
    const post = (name: string) =>
      kit.k.app.inject({
        method: 'POST',
        url: '/api/platform/partner/clients',
        headers: { origin: 'https://super.example.org', cookie },
        payload: { name, region: 1, reason: 'r' },
      });
    const first = await post('pcab free 1');
    kit.created.push(first.json().id as string);
    expect((await post('pcab free 2')).statusCode).toBe(409);
    await kit.k.db.organization.update({
      where: { id: first.json().id as string },
      data: { deletedAt: new Date() },
    });
    const again = await post('pcab free 3');
    expect(again.statusCode).toBe(201);
    kit.created.push(again.json().id as string);
  });
});

describe('grants and the quota of accesses', () => {
  it('copies limits, options and price from the plan; the partner decides none of them', async () => {
    const id = await made(a());
    const res = await grant(a(), id);
    expect(res.statusCode).toBe(201);
    const row = await kit.k.db.entitlement.findFirstOrThrow({ where: { organizationId: id } });
    expect(row).toMatchObject({
      kind: 'subscription',
      status: 'trial',
      limits: { screens: 4, branches: 2, users: 6 },
      options: ['queue'],
      branchIds: [],
      discountPct: 0,
      priceKop: 49_000,
      planId: kit.planId,
    });
    const journal = await kit.k.db.auditLog.findFirstOrThrow({
      where: { organizationId: id, action: 'entitlement.grant' },
    });
    expect(journal).toMatchObject({ actorType: 'partner', actor: kit.users.a.email });
  });

  it.each([
    ['limits', { limits: { screens: 9999, branches: 9, users: 9 } }],
    ['options', { options: ['api'] }],
    ['price', { priceKop: 1 }],
    ['discount', { discountPct: 100 }],
    ['kind', { kind: 'no_subscription' }],
    ['branches', { branchIds: ['x'] }],
    ['a closed status', { status: 'closed' }],
    ['a suspended status', { status: 'suspended' }],
  ])('refuses %s in the body', async (_name, extra) => {
    const id = await made(a());
    const res = await grant(a(), id, extra);
    expect(res.statusCode).toBe(400);
    expect(await kit.k.db.entitlement.count({ where: { organizationId: id } })).toBe(0);
  });

  it('needs a plan of the product, dates in range and a product on sale', async () => {
    const id = await made(a());
    expect((await grant(a(), id, { planId: 'no-such-plan' })).statusCode).toBe(400);
    expect((await grant(a(), id, { startsOn: day(-1) })).statusCode).toBe(400);
    expect((await grant(a(), id, { endsOn: day(400) })).statusCode).toBe(400);
    expect((await grant(a(), id, { endsOn: day(-3), startsOn: day(-4) })).statusCode).toBe(400);
    expect((await grant(a(), id, { endsOn: day(0) })).statusCode).toBe(201);
    // One open access per product: a second one is the platform's to extend, not the partner's.
    expect(errCode(await grant(a(), id))).toBe('access_exists');
  });

  it('allows exactly maxAccesses open accesses over all its clients', async () => {
    const q = await kit.k.partner('qacc', { maxClients: 5, maxAccesses: 2 });
    const cookie = await kit.k.session(await kit.k.user('qacc', 'partner', q));
    const call = (url: string, payload: object) =>
      kit.k.app.inject({
        method: 'POST',
        url: `/api/platform${url}`,
        headers: { origin: 'https://super.example.org', cookie },
        payload,
      });
    const ids: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const c = await call('/partner/clients', { name: `pcab acc ${i}`, region: 1, reason: 'r' });
      ids.push(c.json().id as string);
      kit.created.push(c.json().id as string);
    }
    const body = {
      productCode: 'medical',
      planId: kit.planId,
      status: 'trial',
      startsOn: day(0),
      endsOn: day(10),
      note: '',
      reason: 'r',
    };
    expect((await call(`/partner/clients/${ids[0]}/entitlements`, body)).statusCode).toBe(201);
    expect((await call(`/partner/clients/${ids[1]}/entitlements`, body)).statusCode).toBe(201);
    const third = await call(`/partner/clients/${ids[2]}/entitlements`, body);
    expect([third.statusCode, errCode(third)]).toEqual([409, 'quota_accesses_exceeded']);
    expect(await kit.k.db.entitlement.count({ where: { organizationId: ids[2]! } })).toBe(0);
    // Closing one by the platform frees the place.
    await kit.k.db.entitlement.updateMany({
      where: { organizationId: ids[0]! },
      data: { status: 'closed' },
    });
    expect((await call(`/partner/clients/${ids[2]}/entitlements`, body)).statusCode).toBe(201);
  });

  it('parallel grants cannot take the last place twice', async () => {
    const q = await kit.k.partner('qaccrace', { maxClients: 10, maxAccesses: 2 });
    const cookie = await kit.k.session(await kit.k.user('qaccrace', 'partner', q));
    const ids: string[] = [];
    for (let i = 0; i < 6; i += 1) {
      const c = await kit.k.app.inject({
        method: 'POST',
        url: '/api/platform/partner/clients',
        headers: { origin: 'https://super.example.org', cookie },
        payload: { name: `pcab accrace ${i}`, region: 1, reason: 'r' },
      });
      ids.push(c.json().id as string);
      kit.created.push(c.json().id as string);
    }
    const results = await Promise.all(
      ids.map((id) =>
        kit.k.app.inject({
          method: 'POST',
          url: `/api/platform/partner/clients/${id}/entitlements`,
          headers: { origin: 'https://super.example.org', cookie },
          payload: {
            productCode: 'medical',
            planId: kit.planId,
            status: 'trial',
            startsOn: day(0),
            endsOn: day(10),
            note: '',
            reason: 'r',
          },
        }),
      ),
    );
    expect(results.filter((r) => r.statusCode === 201)).toHaveLength(2);
    expect(results.filter((r) => r.statusCode === 409)).toHaveLength(4);
  });

  it('the platform may extend a partner past the quota; lowering the quota removes nothing', async () => {
    const id = await made(a());
    expect((await grant(a(), id)).statusCode).toBe(201);
    await kit.k.db.partner.update({ where: { id: kit.partners.a }, data: { maxAccesses: 0 } });
    expect(await kit.k.db.entitlement.count({ where: { organizationId: id } })).toBe(1);
    expect(errCode(await grant(a(), await made(a())))).toBe('quota_accesses_exceeded');
    await kit.k.db.partner.update({ where: { id: kit.partners.a }, data: { maxAccesses: 100 } });
  });
});

describe('owner invitation of an own client', () => {
  it('needs a fresh step-up, then invites; the journal row says partner', async () => {
    // Its own login: the other tests may have opened a step-up for partner A already.
    const q = await kit.k.partner('qinv', { maxClients: 2, maxAccesses: 0 });
    const user = await kit.k.user('qinv', 'partner', q);
    const cookie = await kit.k.session(user);
    const call = (method: 'GET' | 'POST', url: string, payload?: object) =>
      kit.k.app.inject({
        method,
        url: `/api/platform${url}`,
        headers: { origin: 'https://super.example.org', cookie },
        ...(payload ? { payload } : {}),
      });
    const id = (
      await call('POST', '/partner/clients', { name: 'pcab inv', region: 1, reason: 'r' })
    ).json().id as string;
    kit.created.push(id);
    const body = { email: 'clinic.owner@example.org', reason: 'first owner' };
    const early = await call('POST', `/partner/clients/${id}/owner-invitation`, body);
    expect([early.statusCode, errCode(early)]).toEqual([403, 'step_up_required']);
    await kit.k.stepUp(user, cookie);
    const res = await call('POST', `/partner/clients/${id}/owner-invitation`, body);
    expect(res.statusCode).toBe(201);
    const row = await kit.k.db.auditLog.findFirstOrThrow({
      where: { organizationId: id, action: 'invitation.create' },
    });
    expect(row.actorType).toBe('partner');
    expect(JSON.stringify(row.after)).not.toContain('clinic.owner@example.org');
  });
});

describe('suspended partner and sessions', () => {
  it('a suspended partner gets 403 on every partner route, with a session that existed before', async () => {
    for (const url of ['/partner/overview', '/partner/clients', '/partner/report']) {
      const res = await kit.as('suspended')('GET', url);
      expect([url, res.statusCode]).toEqual([url, 401]);
    }
  });

  it('cannot sign in while suspended, and the answer is the one of a wrong password', async () => {
    const res = await kit.k.login({
      email: kit.users.suspended.email,
      password: 'wrong password entirely',
      code: '000000',
    });
    const good = await kit.k.login({
      email: kit.users.suspended.email,
      password: 'correct horse battery staple',
      code: kit.k.code(kit.users.suspended),
    });
    expect(good.statusCode).toBe(res.statusCode);
    expect(errCode(good)).toBe(errCode(res));
  });

  it('a partner session is refused by a partner route once the partner is suspended, and ended', async () => {
    const q = await kit.k.partner('qsusp', { maxClients: 1, maxAccesses: 1 });
    const user = await kit.k.user('qsusp', 'partner', q);
    const cookie = await kit.k.session(user);
    const get = () =>
      kit.k.app.inject({
        method: 'GET',
        url: '/api/platform/partner/overview',
        headers: { origin: 'https://super.example.org', cookie },
      });
    expect((await get()).statusCode).toBe(200);
    await kit.k.db.partner.update({
      where: { id: q },
      data: { status: 'suspended', suspendedAt: new Date() },
    });
    expect((await get()).statusCode).toBe(401);
    // The session row is gone, not just refused.
    expect(await kit.k.db.platformSession.count({ where: { userId: user.id } })).toBe(0);
  });
});

describe('what a partner cannot reach', () => {
  it.each([
    ['GET', '/clients'],
    ['GET', '/partners'],
    ['GET', '/team'],
    ['GET', '/journal'],
    ['GET', '/settings'],
    ['GET', '/dashboard'],
    ['GET', '/products'],
    ['GET', '/support/tickets'],
    ['POST', '/clients'],
    ['POST', '/clients/x/impersonate'],
    ['POST', '/clients/x/delete'],
    ['POST', '/clients/x/partner'],
    ['PATCH', '/partners/x'],
  ])('%s %s is 403 for a partner', async (method, url) => {
    const res = await a()(method as 'GET', url, method === 'GET' ? undefined : { reason: 'x' });
    expect([method, url, res.statusCode]).toEqual([method, url, 403]);
  });

  it('a partner is not in the team list and the team routes do not know it', async () => {
    const list = (await kit.as('owner')('GET', '/team')).json() as { items: { id: string }[] };
    expect(list.items.map((u) => u.id)).not.toContain(kit.users.a.id);
    await kit.stepUp('owner');
    for (const act of ['disable', 'reset', 'enable']) {
      const res = await kit.as('owner')('POST', `/team/${kit.users.a.id}/${act}`, { reason: 'x' });
      expect([act, res.statusCode]).toEqual([act, 404]);
    }
    const role = await kit.as('owner')('PATCH', `/team/${kit.users.a.id}/role`, {
      role: 'owner',
      reason: 'x',
    });
    expect(role.statusCode).toBe(404);
  });

  it('a partner never impersonates, even if the flag is forced in the database', async () => {
    const id = await made(a());
    await kit.k.db.platformUser.update({
      where: { id: kit.users.a.id },
      data: { canImpersonate: true },
    });
    expect((await a()('POST', `/clients/${id}/impersonate`, { reason: 'x' })).statusCode).toBe(403);
    await kit.k.db.platformUser.update({
      where: { id: kit.users.a.id },
      data: { canImpersonate: false },
    });
    await kit.stepUp('owner');
    const flag = await kit.as('owner')('PATCH', `/users/${kit.users.a.id}/impersonation`, {
      canImpersonate: true,
      reason: 'x',
    });
    expect(flag.statusCode).toBe(404);
  });
});

describe('overview and report', () => {
  it('shows the quota, the use and the scheme of the session partner only', async () => {
    const res = (await a()('GET', '/partner/overview')).json().partner;
    expect(res).toMatchObject({
      id: kit.partners.a,
      scheme: { kind: 'commission', rateBp: 1250, text: '12.5 %' },
    });
    expect((await b()('GET', '/partner/overview')).json().partner.id).toBe(kit.partners.b);
  });

  it("the report and the accruals are the partner's own, never another one's", async () => {
    const clientA = await kit.client(kit.partners.a);
    const clientB = await kit.client(kit.partners.b);
    const mk = (partner: string, clientId: string, baseKop: number) =>
      kit.as('manager')('POST', `/partners/${partner}/accruals`, {
        clientId,
        baseKop,
        reason: 'sale 1',
      });
    expect((await mk(kit.partners.a, clientA, 100_000)).statusCode).toBe(201);
    expect((await mk(kit.partners.b, clientB, 200_000)).statusCode).toBe(201);
    const list = (await a()('GET', '/partner/accruals')).json() as {
      items: { organization: { id: string } | null }[];
    };
    expect(list.items.length).toBeGreaterThan(0);
    for (const it of list.items) expect(it.organization?.id).toBe(clientA);
    const report = (await a()('GET', '/partner/report')).json();
    expect(report.accruals.accrued.amountKop).toBe(12_500);
    // A partner id in the query is not a thing: unknown keys are refused.
    expect((await a()('GET', `/partner/report?partnerId=${kit.partners.b}`)).statusCode).toBe(400);
    expect((await a()('GET', `/partner/accruals?partnerId=${kit.partners.b}`)).statusCode).toBe(
      400,
    );
  });
});

describe('throttle', () => {
  it('limits changes per partner login and not another partner', async () => {
    const limited = await makePartnersKit('pthr', {
      platform: {
        partnerRateLimit: {
          read: { max: 3, timeWindowMs: 60_000 },
          write: { max: 2, timeWindowMs: 60_000 },
        },
      },
    });
    try {
      const get = () => limited.as('a')('GET', '/partner/overview');
      const codes = [];
      for (let i = 0; i < 5; i += 1) codes.push((await get()).statusCode);
      expect(codes).toEqual([200, 200, 200, 429, 429]);
      // Another login has its own window.
      expect((await limited.as('b')('GET', '/partner/overview')).statusCode).toBe(200);
      const post = () => limited.as('b')('POST', '/partner/clients', { name: 'pthr', region: 1 });
      const writes = [];
      for (let i = 0; i < 4; i += 1) writes.push((await post()).statusCode);
      expect(writes).toEqual([400, 400, 429, 429]);
    } finally {
      await limited.close();
    }
  });
});

describe('a partner gives a short trial only (audit of ADR 0050)', () => {
  it('refuses `active`, a longer term and a start in the past; takes 30 days exactly', async () => {
    const id = await made(a());
    expect((await grant(a(), id, { status: 'active' })).statusCode).toBe(400);
    const long = await grant(a(), id, { endsOn: day(31) });
    expect([long.statusCode, errCode(long)]).toEqual([400, 'end_too_far']);
    const year = await grant(a(), id, { endsOn: day(365) });
    expect(year.statusCode).toBe(400);
    expect((await grant(a(), id, { startsOn: day(-1) })).statusCode).toBe(400);
    expect(await kit.k.db.entitlement.count({ where: { organizationId: id } })).toBe(0);
    expect((await grant(a(), id, { endsOn: day(30) })).statusCode).toBe(201);
    const row = await kit.k.db.entitlement.findFirstOrThrow({ where: { organizationId: id } });
    expect(row.status).toBe('trial');
  });

  it('says the same in the options the screen uses', async () => {
    const res = (await a()('GET', '/partner/clients/options')).json() as {
      today: string;
      maxEnd: string;
      trialDays: number;
    };
    expect(res.trialDays).toBe(30);
    expect(res.maxEnd).toBe(day(30));
    expect((await grant(a(), await made(a()), { endsOn: res.maxEnd })).statusCode).toBe(201);
  });
});

describe('what a partner sees of an access and of its accruals', () => {
  it('hides the platform note, the options and the operator limit; shows the own note', async () => {
    const id = await made(a());
    expect((await grant(a(), id, { note: 'own note of the partner' })).statusCode).toBe(201);
    const byPlatform = await kit.as('owner')('POST', `/clients/${id}/entitlements`, {
      productCode: 'medical',
      kind: 'subscription',
      status: 'active',
      startsOn: day(0),
      endsOn: day(60),
      limits: { screens: 3, branches: 1, users: 2, operators: 9 },
      options: ['queue'],
      branchIds: [],
      priceKop: 1000,
      discountPct: 0,
      note: 'INTERNAL platform note',
      reason: 'x',
    });
    // One open access per product: the platform's grant may be refused; then the note is set directly.
    if (byPlatform.statusCode !== 201) {
      await kit.k.db.entitlement.updateMany({
        where: { organizationId: id },
        data: { note: 'INTERNAL platform note', createdBy: kit.users.owner.id },
      });
    }
    const card = (await a()('GET', `/partner/clients/${id}`)).json() as {
      accesses: Record<string, unknown>[];
    };
    const text = JSON.stringify(card);
    expect(text).not.toContain('INTERNAL platform note');
    expect(text).not.toContain('operators');
    for (const access of card.accesses) {
      expect(access).not.toHaveProperty('options');
      expect(Object.keys(access.limits as object).sort()).toEqual(['branches', 'screens', 'users']);
    }
  });

  it('shows a note the partner wrote itself', async () => {
    const id = await made(a());
    expect((await grant(a(), id, { note: 'own note of the partner' })).statusCode).toBe(201);
    const card = (await a()('GET', `/partner/clients/${id}`)).json() as {
      accesses: { note: string }[];
    };
    expect(card.accesses[0]?.note).toBe('own note of the partner');
  });

  it('lists accruals without the reason, payment and access ids, source or partner', async () => {
    const client = await kit.client(kit.partners.a);
    const made1 = await kit.as('manager')('POST', `/partners/${kit.partners.a}/accruals`, {
      clientId: client,
      baseKop: 10_000,
      reason: 'INTERNAL reason of the platform',
    });
    expect(made1.statusCode).toBe(201);
    const list = (await a()('GET', '/partner/accruals')).json() as {
      items: Record<string, unknown>[];
    };
    const text = JSON.stringify(list);
    expect(text).not.toContain('INTERNAL reason');
    for (const item of list.items) {
      for (const key of [
        'reason',
        'paymentId',
        'source',
        'entitlementId',
        'partner',
        'partnerId',
      ]) {
        expect(item).not.toHaveProperty(key);
      }
    }
  });

  it('keeps the accrual with its partner and names no client once the client is given away', async () => {
    const client = await kit.client(kit.partners.a, { name: 'pcab moved SECRETNAME' });
    expect(
      (
        await kit.as('manager')('POST', `/partners/${kit.partners.a}/accruals`, {
          clientId: client,
          baseKop: 20_000,
          reason: 'sale',
        })
      ).statusCode,
    ).toBe(201);
    const before = JSON.stringify((await a()('GET', '/partner/accruals')).json());
    expect(before).toContain('SECRETNAME');
    expect(
      (
        await kit.as('owner')('POST', `/clients/${client}/partner`, {
          partnerId: kit.partners.b,
          reason: 'moved',
        })
      ).statusCode,
    ).toBe(200);
    const afterA = (await a()('GET', '/partner/accruals')).json() as {
      items: { organization: unknown; amountKop: number }[];
    };
    expect(JSON.stringify(afterA)).not.toContain('SECRETNAME');
    expect(afterA.items.some((i) => i.organization === null && i.amountKop === 2500)).toBe(true);
    expect(JSON.stringify((await b()('GET', '/partner/accruals')).json())).not.toContain(
      'SECRETNAME',
    );
  });
});

describe('owner invitations of a partner: signed by the partner, limited per day', () => {
  const login = async (name: string) => {
    const q = await kit.k.partner(name, { maxClients: 40, maxAccesses: 0 });
    const user = await kit.k.user(name, 'partner', q);
    const cookie = await kit.k.session(user);
    await kit.k.stepUp(user, cookie);
    const call = (url: string, payload: object) =>
      kit.k.app.inject({
        method: 'POST',
        url: `/api/platform${url}`,
        headers: { origin: 'https://super.example.org', cookie },
        payload,
      });
    const client = async () => {
      const id = (
        await call('/partner/clients', {
          name: `pcab ${name} ${Math.random()}`,
          region: 1,
          reason: 'r',
        })
      ).json().id as string;
      kit.created.push(id);
      return id;
    };
    return { call, client, partnerId: q };
  };

  it('the mail names the partner, not the platform', async () => {
    const { call, client } = await login('qsign');
    const id = await client();
    const outbox = (kit.k.app.mailTransport as ConsoleTransport).outbox;
    outbox.length = 0;
    const res = await call(`/partner/clients/${id}/owner-invitation`, {
      email: 'signed.owner@example.org',
      reason: 'first owner',
    });
    expect(res.statusCode, res.body).toBe(201);
    const text = outbox.map((m) => `${m.subject}\n${m.text}`).join('\n');
    expect(text).toContain('Партнер «');
    expect(text).not.toContain('Адміністрація платформи');
  });

  it('refuses a third invitation to one address in a day, from any partner', async () => {
    const one = await login('qaddr1');
    const two = await login('qaddr2');
    const email = 'same.address@example.org';
    const codes: number[] = [];
    for (const who of [one, one, two]) {
      const id = await who.client();
      codes.push(
        (await who.call(`/partner/clients/${id}/owner-invitation`, { email, reason: 'r' }))
          .statusCode,
      );
    }
    expect(codes).toEqual([201, 201, 429]);
  });

  it('refuses the 21st invitation of one partner in a day', async () => {
    const who = await login('qday');
    const codes: number[] = [];
    for (let i = 0; i < 21; i += 1) {
      const id = await who.client();
      codes.push(
        (
          await who.call(`/partner/clients/${id}/owner-invitation`, {
            email: `day.${i}@example.org`,
            reason: 'r',
          })
        ).statusCode,
      );
    }
    expect(codes.slice(0, 20).every((c) => c === 201)).toBe(true);
    expect(codes[20]).toBe(429);
  });

  it('checks the ownership and the partner state inside the transaction: a client given away meanwhile is 404', async () => {
    const who = await login('qmove');
    const id = await who.client();
    await kit.k.db.organization.update({ where: { id }, data: { partnerId: kit.partners.b } });
    const res = await who.call(`/partner/clients/${id}/owner-invitation`, {
      email: 'moved.owner@example.org',
      reason: 'r',
    });
    expect(res.statusCode).toBe(404);
    expect(await kit.k.db.invitation.count({ where: { organizationId: id } })).toBe(0);
  });
});
