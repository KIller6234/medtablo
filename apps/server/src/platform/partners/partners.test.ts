// СА-10, P6.3, P6.4 (ADR 0050): the platform side. Partners, quota and scheme, suspension, deletion,
// the assignment of a client, the logins of a partner (with the real setup link and TOTP sign-in),
// accruals (arithmetic, rate frozen in the row, paid and cancelled once) and the reports.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { errCode, PLATFORM_ORIGIN } from '../test-kit.js';
import { base32Decode, totpCode, totpStep } from '../totp.js';
import { makePartnersKit, type PartnersKit } from './test-support.js';

let kit: PartnersKit;
const owner = () => kit.as('owner');
const manager = () => kit.as('manager');
let n = 0;

beforeAll(async () => {
  kit = await makePartnersKit('psa');
}, 600_000);
afterAll(async () => {
  await kit.close();
});

const create = async (over: object = {}, call = manager()) => {
  n += 1;
  const res = await call('POST', '/partners', {
    name: `psa partner ${n} ${Math.random().toString(36).slice(2, 8)}`,
    maxClients: 5,
    maxAccesses: 5,
    rateKind: 'commission',
    rateBp: 1000,
    reason: 'signed the agreement',
    ...over,
  });
  if (res.statusCode === 201) kit.extraPartners.push(res.json().id as string);
  return res;
};
const partner = async (over: object = {}) => (await create(over)).json().id as string;
const row = (id: string) => kit.k.db.partner.findUniqueOrThrow({ where: { id } });
const journal = (entityId: string, action: string) =>
  kit.k.db.auditLog.findMany({ where: { entityId, action }, orderBy: { createdAt: 'asc' } });

describe('create and edit', () => {
  it('creates a partner with a zero-risk journal row (the e-mail masked) and a reason', async () => {
    const res = await create({ contactEmail: 'boss@partner.example.org', note: 'Львів' });
    expect(res.statusCode).toBe(201);
    const id = res.json().id as string;
    expect(await row(id)).toMatchObject({
      status: 'active',
      maxClients: 5,
      rateBp: 1000,
      createdBy: kit.users.manager.id,
    });
    const [entry] = await journal(id, 'partner.create');
    expect(entry).toMatchObject({
      actorType: 'platform',
      actor: kit.users.manager.email,
      reason: 'signed the agreement',
    });
    expect(JSON.stringify(entry!.after)).not.toContain('boss@partner.example.org');
  });

  it.each([
    ['no reason', { reason: undefined }],
    ['blank reason', { reason: '   ' }],
    ['rate above 100 %', { rateBp: 10_001 }],
    ['negative rate', { rateBp: -1 }],
    ['a fractional rate', { rateBp: 12.5 }],
    ['negative quota', { maxClients: -1 }],
    ['absurd quota', { maxAccesses: 10_000_000 }],
    ['unknown kind', { rateKind: 'bonus' }],
    ['an empty name', { name: '  ' }],
    ['a bad contact', { contactEmail: 'not-an-email' }],
    ['an unknown key', { status: 'suspended' }],
    ['control characters', { name: 'bad\u0000name' }],
  ])('400 for %s and no row', async (_n, over) => {
    const before = await kit.k.db.partner.count();
    const res = await create(over);
    expect(res.statusCode).toBe(400);
    expect(await kit.k.db.partner.count()).toBe(before);
  });

  it('takes the edges 0 % and 100 %', async () => {
    expect((await create({ rateBp: 0 })).statusCode).toBe(201);
    expect((await create({ rateBp: 10_000 })).statusCode).toBe(201);
  });

  it('refuses the same name in another case', async () => {
    const first = await create({ name: 'psa Same Name' });
    expect(first.statusCode).toBe(201);
    const second = await create({ name: 'PSA SAME name' });
    expect([second.statusCode, errCode(second)]).toEqual([409, 'partner_name_taken']);
  });

  it('edits quota and scheme with before and after of the changed fields only', async () => {
    const id = await partner();
    const res = await manager()('PATCH', `/partners/${id}`, {
      maxClients: 9,
      rateBp: 1500,
      rateKind: 'discount',
      reason: 'new terms',
    });
    expect(res.statusCode).toBe(200);
    expect(await row(id)).toMatchObject({ maxClients: 9, rateBp: 1500, rateKind: 'discount' });
    const [entry] = await journal(id, 'partner.update');
    expect(entry!.before).toEqual({ maxClients: 5, rateBp: 1000, rateKind: 'commission' });
    expect(entry!.after).toEqual({ maxClients: 9, rateBp: 1500, rateKind: 'discount' });
  });

  it('says nothing changed instead of writing an empty journal row', async () => {
    const id = await partner();
    const res = await manager()('PATCH', `/partners/${id}`, { maxClients: 5, reason: 'same' });
    expect([res.statusCode, errCode(res)]).toEqual([409, 'nothing_to_change']);
    expect(await journal(id, 'partner.update')).toHaveLength(0);
    expect((await manager()('PATCH', `/partners/${id}`, { reason: 'x' })).statusCode).toBe(400);
    expect((await manager()('PATCH', `/partners/${id}`, { maxClients: 1 })).statusCode).toBe(400);
  });

  it('a rate change does not move accruals that already exist', async () => {
    const id = await partner({ rateBp: 1000 });
    const client = await kit.client(id);
    const made = await manager()('POST', `/partners/${id}/accruals`, {
      clientId: client,
      baseKop: 100_000,
      reason: 'sale',
    });
    expect(made.json().amountKop).toBe(10_000);
    await manager()('PATCH', `/partners/${id}`, { rateBp: 5000, reason: 'raise' });
    const old = await kit.k.db.partnerAccrual.findFirstOrThrow({ where: { partnerId: id } });
    expect(old).toMatchObject({ rateBp: 1000, amountKop: 10_000 });
    const next = await manager()('POST', `/partners/${id}/accruals`, {
      clientId: client,
      baseKop: 100_000,
      reason: 'sale 2',
    });
    expect(next.json().amountKop).toBe(50_000);
  });

  it('404 for a missing partner everywhere', async () => {
    for (const [method, url] of [
      ['GET', '/partners/nope'],
      ['PATCH', '/partners/nope'],
      ['GET', '/partners/nope/accruals'],
      ['GET', '/partners/nope/report'],
    ] as const) {
      const res = await manager()(
        method,
        url,
        method === 'PATCH' ? { rateBp: 1, reason: 'x' } : undefined,
      );
      expect([url, res.statusCode]).toEqual([url, 404]);
    }
  });
});

describe('list, card and filters', () => {
  it('lists with use of the quota, filters by status and name', async () => {
    const id = await partner({ name: 'psa listed Ž' });
    await kit.client(id);
    const res = (await manager()('GET', '/partners?search=listed')).json() as {
      items: { id: string; used: { clients: number }; status: string }[];
    };
    expect(res.items.find((p) => p.id === id)?.used).toEqual({ clients: 1, accesses: 0 });
    const suspended = (await manager()('GET', '/partners?status=suspended')).json() as {
      items: { id: string }[];
    };
    expect(suspended.items.map((p) => p.id)).not.toContain(id);
    // LIKE wildcards typed by the operator are plain text.
    expect(
      ((await manager()('GET', '/partners?search=%25')).json() as { total: number }).total,
    ).toBe(0);
  });

  it('the card shows clients and logins, never a hash or a secret', async () => {
    const id = await partner();
    const client = await kit.client(id);
    const card = (await manager()('GET', `/partners/${id}`)).json();
    expect(card.clients.map((c: { id: string }) => c.id)).toEqual([client]);
    expect(JSON.stringify(card)).not.toMatch(/passwordHash|totpSecret|tokenHash/);
  });

  it('the clients list filters by partner and says who the partner is', async () => {
    const id = await partner();
    const mine = await kit.client(id);
    const none = await kit.client(null);
    const byPartner = (await manager()('GET', `/clients?partner=${id}&pageSize=100`)).json();
    expect(byPartner.items.map((c: { id: string }) => c.id)).toEqual([mine]);
    expect(byPartner.items[0].partner).toMatchObject({ id });
    const nobody = (await manager()('GET', '/clients?partner=none&pageSize=100')).json();
    expect(nobody.items.map((c: { id: string }) => c.id)).toContain(none);
    expect(nobody.items.map((c: { id: string }) => c.id)).not.toContain(mine);
  });
});

describe('suspend, restore, delete', () => {
  it('suspend needs the owner and a fresh step-up, ends sessions, keeps clients', async () => {
    const id = await partner();
    const client = await kit.client(id);
    const user = await kit.k.user(`susp${n}`, 'partner', id);
    const cookie = await kit.k.session(user);
    const body = { reason: 'overdue report' };
    expect((await manager()('POST', `/partners/${id}/suspend`, body)).statusCode).toBe(403);
    const fresh = await kit.fresh('owner');
    const early = await fresh.call('POST', `/partners/${id}/suspend`, body);
    expect([early.statusCode, errCode(early)]).toEqual([403, 'step_up_required']);
    await fresh.stepUp();
    expect((await fresh.call('POST', `/partners/${id}/suspend`, body)).statusCode).toBe(200);
    expect(await row(id)).toMatchObject({ status: 'suspended' });
    expect(await kit.k.db.platformSession.count({ where: { userId: user.id } })).toBe(0);
    const old = await kit.k.app.inject({
      method: 'GET',
      url: '/api/platform/partner/overview',
      headers: { origin: PLATFORM_ORIGIN, cookie },
    });
    expect(old.statusCode).toBe(401);
    expect(
      (await kit.k.db.organization.findUniqueOrThrow({ where: { id: client } })).partnerId,
    ).toBe(id);
    const [entry] = await journal(id, 'partner.suspend');
    expect(entry).toMatchObject({
      reason: 'overdue report',
      after: { status: 'suspended', loginsEnded: 1 },
    });
    // Twice is nothing to do; sign-in stays closed.
    expect(errCode(await fresh.call('POST', `/partners/${id}/suspend`, body))).toBe(
      'nothing_to_change',
    );
    const login = await kit.k.login({
      email: user.email,
      password: 'correct horse battery staple',
      code: kit.k.code(user),
    });
    expect(login.statusCode).toBe(401);
  });

  it('restore opens the sign-in again', async () => {
    const id = await partner();
    const user = await kit.k.user(`rest${n}`, 'partner', id);
    await kit.stepUp('owner');
    await owner()('POST', `/partners/${id}/suspend`, { reason: 'x' });
    expect((await manager()('POST', `/partners/${id}/restore`, { reason: 'x' })).statusCode).toBe(
      403,
    );
    expect(
      (await owner()('POST', `/partners/${id}/restore`, { reason: 'paid up' })).statusCode,
    ).toBe(200);
    expect(await kit.k.session(user)).toContain('=');
    expect(errCode(await owner()('POST', `/partners/${id}/restore`, { reason: 'x' }))).toBe(
      'nothing_to_change',
    );
  });

  it('deletes a partner with nothing attached, with its logins; keeps one with clients or accruals', async () => {
    await kit.stepUp('owner');
    const empty = await partner();
    const user = await kit.k.user(`del${n}`, 'partner', empty);
    expect(
      (await owner()('POST', `/partners/${empty}/delete`, { reason: 'mistake' })).statusCode,
    ).toBe(200);
    expect(await kit.k.db.partner.count({ where: { id: empty } })).toBe(0);
    expect(await kit.k.db.platformUser.count({ where: { id: user.id } })).toBe(0);
    expect(await journal(empty, 'partner.delete')).toHaveLength(1);

    const withClient = await partner();
    const client = await kit.client(withClient);
    const res = await owner()('POST', `/partners/${withClient}/delete`, { reason: 'x' });
    expect([res.statusCode, errCode(res)]).toEqual([409, 'partner_in_use']);
    // The client leaves; an accrual still keeps the partner.
    await manager()('POST', `/clients/${client}/partner`, { partnerId: null, reason: 'moved' });
    await kit.k.db.organization.update({ where: { id: client }, data: { partnerId: withClient } });
    await manager()('POST', `/partners/${withClient}/accruals`, {
      clientId: client,
      baseKop: 100,
      reason: 'x',
    });
    await kit.k.db.organization.update({ where: { id: client }, data: { partnerId: null } });
    expect(errCode(await owner()('POST', `/partners/${withClient}/delete`, { reason: 'x' }))).toBe(
      'partner_in_use',
    );
    expect(await kit.k.db.partner.count({ where: { id: withClient } })).toBe(1);
  });

  it('a soft-deleted client still keeps its partner from being deleted', async () => {
    const id = await partner();
    const client = await kit.client(id);
    await kit.k.db.organization.update({ where: { id: client }, data: { deletedAt: new Date() } });
    await kit.stepUp('owner');
    expect(errCode(await owner()('POST', `/partners/${id}/delete`, { reason: 'x' }))).toBe(
      'partner_in_use',
    );
  });
});

describe('assigning a client', () => {
  it('gives, moves and takes back a client, with a reason and before/after', async () => {
    const p1 = await partner();
    const p2 = await partner();
    const client = await kit.client(null);
    const set = (partnerId: string | null, reason = 'agreement 7') =>
      manager()('POST', `/clients/${client}/partner`, { partnerId, reason });
    expect((await set(p1)).statusCode).toBe(200);
    expect((await set(p2)).statusCode).toBe(200);
    expect((await set(null)).statusCode).toBe(200);
    const entries = await kit.k.db.auditLog.findMany({
      where: { organizationId: client, action: 'partner.client_assign' },
      orderBy: { createdAt: 'asc' },
    });
    expect(entries.map((e) => [e.before, e.after])).toEqual([
      [{ partnerId: null }, { partnerId: p1 }],
      [{ partnerId: p1 }, { partnerId: p2 }],
      [{ partnerId: p2 }, { partnerId: null }],
    ]);
    expect(errCode(await set(null))).toBe('nothing_to_change');
    expect(
      (await manager()('POST', `/clients/${client}/partner`, { partnerId: p1, reason: '' }))
        .statusCode,
    ).toBe(400);
  });

  it('is not limited by the quota; refuses a suspended or a missing partner and a missing client', async () => {
    const full = await partner({ maxClients: 0 });
    const client = await kit.client(null);
    expect(
      (await manager()('POST', `/clients/${client}/partner`, { partnerId: full, reason: 'x' }))
        .statusCode,
    ).toBe(200);
    const closed = kit.partners.suspended;
    const other = await kit.client(null);
    expect(
      errCode(
        await manager()('POST', `/clients/${other}/partner`, { partnerId: closed, reason: 'x' }),
      ),
    ).toBe('partner_suspended');
    expect(
      (await manager()('POST', `/clients/${other}/partner`, { partnerId: 'nope', reason: 'x' }))
        .statusCode,
    ).toBe(404);
    expect(
      (await manager()('POST', '/clients/nope/partner', { partnerId: full, reason: 'x' }))
        .statusCode,
    ).toBe(404);
  });

  it('a clinic cannot change its own partner through the tenant client', async () => {
    const { forOrganization, NOOP_HOOKS } = await import('../../tenant.js');
    const client = await kit.client(null);
    const tenant = forOrganization(kit.k.db, client, NOOP_HOOKS);
    await expect(
      tenant.organization.update({ where: { id: client }, data: { partnerId: kit.partners.a } }),
    ).rejects.toThrow(/not allowed/);
  });
});

describe('logins of a partner', () => {
  it('invites with a one-time link, the person sets a password and TOTP and signs in', async () => {
    const id = await partner();
    await kit.stepUp('owner');
    const email = kit.k.email(`invited${n}`);
    const res = await owner()('POST', `/partners/${id}/users`, {
      email,
      name: 'Партнер Менеджер',
      reason: 'sales manager',
    });
    expect(res.statusCode).toBe(201);
    const issued = res.json() as { link: string; user: { id: string; state: string } };
    expect(issued.user.state).toBe('pending');
    const created = await kit.k.db.platformUser.findUniqueOrThrow({ where: { email } });
    expect(created).toMatchObject({ role: 'partner', partnerId: id, canImpersonate: false });
    // Not a word of the link in the journal.
    const [entry] = await journal(created.id, 'platform_user.create');
    expect(JSON.stringify(entry)).not.toContain(new URL(issued.link).hash.slice(7));

    const token = new URL(issued.link).hash.replace('#token=', '');
    const post = (url: string, payload: object) =>
      kit.k.app.inject({
        method: 'POST',
        url: `/api/platform/auth/setup${url}`,
        headers: { origin: PLATFORM_ORIGIN },
        payload,
      });
    const password = 'a long enough partner password';
    const started = await post('/start', { token, password });
    expect(started.statusCode).toBe(200);
    const { secret, state } = started.json() as { secret: string; state: string };
    const key = base32Decode(secret);
    expect(
      (await post('/complete', { token, state, code: totpCode(key, totpStep(kit.k.now())) }))
        .statusCode,
    ).toBe(200);
    kit.k.advance(60_000);
    // A wrong code is refused; the right one signs in as a partner, and only as one.
    const bad = await kit.k.login({ email, password, code: '000000' });
    expect(bad.statusCode).toBe(401);
    kit.k.advance(60_000);
    const ok = await kit.k.login({ email, password, code: totpCode(key, totpStep(kit.k.now())) });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().user).toMatchObject({ role: 'partner' });
    // The partner id stays on the server.
    expect(ok.json().user).not.toHaveProperty('partnerId');
  });

  it('only the owner with a step-up invites; a manager and a partner cannot', async () => {
    const id = await partner();
    const body = { email: kit.k.email('nobody'), name: 'N', reason: 'x' };
    expect((await manager()('POST', `/partners/${id}/users`, body)).statusCode).toBe(403);
    expect((await kit.as('a')('POST', `/partners/${id}/users`, body)).statusCode).toBe(403);
    expect(await kit.k.db.platformUser.count({ where: { email: body.email } })).toBe(0);
  });

  it('refuses an e-mail that already has a login, and an unknown partner', async () => {
    const id = await partner();
    await kit.stepUp('owner');
    const taken = await owner()('POST', `/partners/${id}/users`, {
      email: kit.users.manager.email,
      name: 'N',
      reason: 'x',
    });
    expect([taken.statusCode, errCode(taken)]).toEqual([409, 'email_taken']);
    expect(
      (
        await owner()('POST', '/partners/nope/users', {
          email: kit.k.email('z'),
          name: 'N',
          reason: 'x',
        })
      ).statusCode,
    ).toBe(404);
  });

  it('disable, enable and reset work on a login of THAT partner only', async () => {
    const mine = await partner();
    const other = await partner();
    const user = await kit.k.user(`d${n}`, 'partner', mine);
    const cookie = await kit.k.session(user);
    await kit.stepUp('owner');
    // Another partner's address does not reach it.
    for (const act of ['disable', 'enable', 'reset']) {
      const res = await owner()('POST', `/partners/${other}/users/${user.id}/${act}`, {
        reason: 'x',
      });
      expect([act, res.statusCode]).toEqual([act, 404]);
    }
    // A staff member is not reachable through a partner either.
    expect(
      (
        await owner()('POST', `/partners/${mine}/users/${kit.users.manager.id}/disable`, {
          reason: 'x',
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (await owner()('POST', `/partners/${mine}/users/${user.id}/disable`, { reason: 'left' }))
        .statusCode,
    ).toBe(200);
    const after = await kit.k.app.inject({
      method: 'GET',
      url: '/api/platform/auth/me',
      headers: { origin: PLATFORM_ORIGIN, cookie },
    });
    expect(after.statusCode).toBe(401);
    expect(
      (await owner()('POST', `/partners/${mine}/users/${user.id}/enable`, { reason: 'back' }))
        .statusCode,
    ).toBe(200);
    const reset = await owner()('POST', `/partners/${mine}/users/${user.id}/reset`, {
      reason: 'lost phone',
    });
    expect(reset.statusCode).toBe(200);
    expect(reset.json().user.state).toBe('pending');
    expect(reset.headers['cache-control']).toBe('no-store');
  });
});

describe('accruals', () => {
  const accrue = (id: string, body: object, call = manager()) =>
    call('POST', `/partners/${id}/accruals`, { reason: 'sale', ...body });

  it('computes the amount from the rate (half up) and stores the scheme as it was', async () => {
    const id = await partner({ rateBp: 1250 });
    const client = await kit.client(id);
    const res = await accrue(id, { clientId: client, baseKop: 12_345 });
    expect(res.statusCode).toBe(201);
    expect(res.json().amountKop).toBe(1543); // 1543.125 -> 1543
    const row1 = await kit.k.db.partnerAccrual.findUniqueOrThrow({ where: { id: res.json().id } });
    expect(row1).toMatchObject({
      baseKop: 12_345,
      rateKind: 'commission',
      rateBp: 1250,
      amountKop: 1543,
      currency: 'UAH',
      source: 'manual',
      status: 'accrued',
      paymentId: null,
      createdBy: kit.users.manager.id,
    });
    expect((await accrue(id, { clientId: client, baseKop: 1 })).json().amountKop).toBe(0);
    const half = await partner({ rateBp: 5000 });
    const hc = await kit.client(half);
    expect((await accrue(half, { clientId: hc, baseKop: 1 })).json().amountKop).toBe(1);
  });

  it('handles the biggest sale exactly', async () => {
    const id = await partner({ rateBp: 3333 });
    const client = await kit.client(id);
    const res = await accrue(id, { clientId: client, baseKop: 2_000_000_000 });
    expect(res.statusCode).toBe(201);
    expect(res.json().amountKop).toBe(666_600_000);
  });

  it.each([
    ['zero', 0],
    ['negative', -5],
    ['fractional', 10.5],
    ['over the limit', 2_000_000_001],
    ['a string', '100'],
  ])('refuses a base that is %s', async (_n, baseKop) => {
    const id = await partner();
    const client = await kit.client(id);
    expect((await accrue(id, { clientId: client, baseKop })).statusCode).toBe(400);
    expect(await kit.k.db.partnerAccrual.count({ where: { partnerId: id } })).toBe(0);
  });

  it('needs a reason; a client of another partner or nobody, an access of another client, a future day', async () => {
    const id = await partner();
    const other = await partner();
    const mine = await kit.client(id);
    const theirs = await kit.client(other);
    const nobody = await kit.client(null);
    expect(
      (await manager()('POST', `/partners/${id}/accruals`, { clientId: mine, baseKop: 100 }))
        .statusCode,
    ).toBe(400);
    for (const c of [theirs, nobody, 'nope']) {
      const res = await accrue(id, { clientId: c, baseKop: 100 });
      expect([c, res.statusCode, errCode(res)]).toEqual([c, 400, 'client_not_of_partner']);
    }
    const access = await kit.k.db.entitlement.create({
      data: {
        organizationId: theirs,
        productCode: 'medical',
        limits: { screens: 1, branches: 1, users: 1 },
        startsAt: new Date(),
        endsAt: new Date(Date.now() + 86_400_000),
        status: 'active',
        createdBy: 'test',
      },
    });
    expect(
      errCode(await accrue(id, { clientId: mine, entitlementId: access.id, baseKop: 100 })),
    ).toBe('access_not_of_client');
    expect(
      errCode(await accrue(id, { clientId: mine, baseKop: 100, accruedOn: '2099-01-01' })),
    ).toBe('accrued_in_future');
    expect(await kit.k.db.partnerAccrual.count({ where: { partnerId: id } })).toBe(0);
  });

  it('links the access and its product; journals the numbers on the client too', async () => {
    const id = await partner({ rateBp: 1000 });
    const client = await kit.client(id);
    const access = await kit.k.db.entitlement.create({
      data: {
        organizationId: client,
        productCode: 'medical',
        limits: { screens: 1, branches: 1, users: 1 },
        startsAt: new Date(),
        endsAt: new Date(Date.now() + 86_400_000),
        status: 'active',
        createdBy: 'test',
      },
    });
    const res = await accrue(id, {
      clientId: client,
      entitlementId: access.id,
      baseKop: 50_000,
      accruedOn: '2026-12-01',
    });
    expect(res.statusCode).toBe(201);
    const stored = await kit.k.db.partnerAccrual.findUniqueOrThrow({
      where: { id: res.json().id },
    });
    expect(stored).toMatchObject({
      entitlementId: access.id,
      productCode: 'medical',
      amountKop: 5000,
    });
    const [entry] = await journal(res.json().id, 'partner.accrual_create');
    expect(entry).toMatchObject({ organizationId: client, reason: 'sale', actorType: 'platform' });
    expect(entry!.after).toMatchObject({
      baseKop: 50_000,
      rateBp: 1000,
      amountKop: 5000,
      accruedOn: '2026-12-01',
    });
  });

  it('the database refuses a wrong amount, a rate over 100 % and a broken state', async () => {
    const id = await partner();
    const client = await kit.client(id);
    const data = {
      partnerId: id,
      organizationId: client,
      rateKind: 'commission' as const,
      reason: 'x',
      createdBy: 'test',
      accruedOn: new Date('2026-12-01'),
    };
    await expect(
      kit.k.db.partnerAccrual.create({
        data: { ...data, baseKop: 100, rateBp: 1000, amountKop: 11 },
      }),
    ).rejects.toThrow();
    await expect(
      kit.k.db.partnerAccrual.create({
        data: { ...data, baseKop: 100, rateBp: 10_001, amountKop: 100 },
      }),
    ).rejects.toThrow();
    await expect(
      kit.k.db.partnerAccrual.create({
        data: { ...data, baseKop: 100, rateBp: 1000, amountKop: 10, status: 'paid' },
      }),
    ).rejects.toThrow();
    await expect(
      kit.k.db.partner.update({ where: { id }, data: { rateBp: 10_001 } }),
    ).rejects.toThrow();
  });

  it('paid and cancelled: the owner, a fresh step-up, a reason, once', async () => {
    const id = await partner();
    const client = await kit.client(id);
    const a1 = (await accrue(id, { clientId: client, baseKop: 10_000 })).json().id as string;
    const a2 = (await accrue(id, { clientId: client, baseKop: 20_000 })).json().id as string;
    const url = (acc: string, act: string) => `/partners/${id}/accruals/${acc}/${act}`;
    expect((await manager()('POST', url(a1, 'paid'), { reason: 'bank' })).statusCode).toBe(403);
    const fresh = await kit.fresh('owner');
    const early = await fresh.call('POST', url(a1, 'paid'), { reason: 'bank' });
    expect([early.statusCode, errCode(early)]).toEqual([403, 'step_up_required']);
    await fresh.stepUp();
    expect((await owner()('POST', url(a1, 'paid'), {})).statusCode).toBe(400);
    expect(
      (await owner()('POST', url(a1, 'paid'), { reason: 'bank statement 12' })).statusCode,
    ).toBe(200);
    expect(await kit.k.db.partnerAccrual.findUniqueOrThrow({ where: { id: a1 } })).toMatchObject({
      status: 'paid',
      paidBy: kit.users.owner.id,
    });
    // Final: neither paid again, nor cancelled afterwards.
    expect(errCode(await owner()('POST', url(a1, 'paid'), { reason: 'again' }))).toBe(
      'accrual_not_open',
    );
    expect(errCode(await owner()('POST', url(a1, 'cancel'), { reason: 'oops' }))).toBe(
      'accrual_not_open',
    );
    expect(
      (await owner()('POST', url(a2, 'cancel'), { reason: 'sale fell through' })).statusCode,
    ).toBe(200);
    expect(errCode(await owner()('POST', url(a2, 'paid'), { reason: 'x' }))).toBe(
      'accrual_not_open',
    );
    const [entry] = await journal(a1, 'partner.accrual_paid');
    expect(entry).toMatchObject({ reason: 'bank statement 12', before: { status: 'accrued' } });
  });

  it('a parallel double payment marks it once', async () => {
    const id = await partner();
    const client = await kit.client(id);
    const acc = (await accrue(id, { clientId: client, baseKop: 10_000 })).json().id as string;
    await kit.stepUp('owner');
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        owner()('POST', `/partners/${id}/accruals/${acc}/paid`, { reason: 'bank' }),
      ),
    );
    expect(results.filter((r) => r.statusCode === 200)).toHaveLength(1);
    expect(await journal(acc, 'partner.accrual_paid')).toHaveLength(1);
  });

  it('an accrual of one partner cannot be touched through the address of another', async () => {
    const id = await partner();
    const other = await partner();
    const client = await kit.client(id);
    const acc = (await accrue(id, { clientId: client, baseKop: 10_000 })).json().id as string;
    await kit.stepUp('owner');
    const res = await owner()('POST', `/partners/${other}/accruals/${acc}/paid`, { reason: 'x' });
    expect(res.statusCode).toBe(404);
    expect((await kit.k.db.partnerAccrual.findUniqueOrThrow({ where: { id: acc } })).status).toBe(
      'accrued',
    );
  });

  it('lists with filters and pages, newest first, and says who and what', async () => {
    const id = await partner({ rateBp: 1000 });
    const client = await kit.client(id);
    for (const day of ['2026-11-01', '2026-11-15', '2026-12-02']) {
      await accrue(id, { clientId: client, baseKop: 1000, accruedOn: day });
    }
    const all = (await manager()('GET', `/partners/${id}/accruals`)).json();
    expect(all.items.map((i: { accruedOn: string }) => i.accruedOn)).toEqual([
      '2026-12-02',
      '2026-11-15',
      '2026-11-01',
    ]);
    expect(all.items[0]).toMatchObject({
      organization: { id: client },
      partner: { id },
      amountKop: 100,
    });
    const nov = (
      await manager()('GET', `/partners/${id}/accruals?from=2026-11-01&to=2026-11-30`)
    ).json();
    expect(nov.total).toBe(2);
    const page = (await manager()('GET', `/partners/${id}/accruals?pageSize=2&page=2`)).json();
    expect(page.items).toHaveLength(1);
    expect((await manager()('GET', `/partners/${id}/accruals?status=bogus`)).statusCode).toBe(400);
  });
});

describe('reports', () => {
  it('sums accrued, paid and cancelled for a period of days (inclusive) and shows what is owed', async () => {
    const id = await partner({ rateBp: 1000 });
    const client = await kit.client(id);
    const mk = async (baseKop: number, accruedOn: string) =>
      (
        await manager()('POST', `/partners/${id}/accruals`, {
          clientId: client,
          baseKop,
          accruedOn,
          reason: 's',
        })
      ).json().id as string;
    const paid = await mk(100_000, '2026-11-10');
    const cancelled = await mk(50_000, '2026-11-20');
    await mk(30_005, '2026-11-30'); // 3000.5 -> 3001
    await mk(70_000, '2026-12-05'); // outside November
    await kit.stepUp('owner');
    await owner()('POST', `/partners/${id}/accruals/${paid}/paid`, { reason: 'bank' });
    await owner()('POST', `/partners/${id}/accruals/${cancelled}/cancel`, { reason: 'refund' });
    const nov = (
      await manager()('GET', `/partners/${id}/report?from=2026-11-01&to=2026-11-30`)
    ).json();
    expect(nov.accruals).toEqual({
      accrued: { count: 1, baseKop: 30_005, amountKop: 3001 },
      paid: { count: 1, baseKop: 100_000, amountKop: 10_000 },
      cancelled: { count: 1, baseKop: 50_000, amountKop: 5000 },
    });
    expect(nov.owedKop).toBe(3001);
    expect(nov.clients.total).toBe(1);
    const all = (await manager()('GET', `/partners/${id}/report`)).json();
    expect(all.accruals.accrued).toEqual({ count: 2, baseKop: 100_005, amountKop: 10_001 });
    // A day with nothing is zeros, not an error.
    const none = (
      await manager()('GET', `/partners/${id}/report?from=2030-01-01&to=2030-01-31`)
    ).json();
    expect(none.accruals.accrued).toEqual({ count: 0, baseKop: 0, amountKop: 0 });
    expect(
      (await manager()('GET', `/partners/${id}/report?from=2026-12-01&to=2026-11-01`)).statusCode,
    ).toBe(400);
    expect((await manager()('GET', `/partners/${id}/report?from=2026-13-40`)).statusCode).toBe(400);
  });

  it('the table of all partners has per partner rows and totals that add up', async () => {
    const report = (await manager()('GET', '/partners/report')).json() as {
      items: { accruals: Record<string, { amountKop: number }> }[];
      total: Record<string, { amountKop: number }>;
    };
    for (const k of ['accrued', 'paid', 'cancelled']) {
      const sum = report.items.reduce((s, it) => s + it.accruals[k]!.amountKop, 0);
      expect(report.total[k]!.amountKop).toBe(sum);
    }
  });

  it('counts the clients and accesses a partner made in the period', async () => {
    const id = await partner();
    const client = await kit.client(id);
    await kit.k.db.entitlement.create({
      data: {
        organizationId: client,
        productCode: 'medical',
        limits: { screens: 1, branches: 1, users: 1 },
        startsAt: new Date(),
        endsAt: new Date(Date.now() + 86_400_000),
        status: 'active',
        createdBy: 'test',
      },
    });
    const report = (await manager()('GET', `/partners/${id}/report`)).json();
    expect(report).toMatchObject({ clients: { total: 1, created: 1 }, accessesGranted: 1 });
    const past = (
      await manager()('GET', `/partners/${id}/report?from=2020-01-01&to=2020-01-31`)
    ).json();
    expect(past).toMatchObject({ clients: { total: 1, created: 0 }, accessesGranted: 0 });
  });
});

describe('a manager changes money terms only with a fresh code (audit of ADR 0050)', () => {
  it.each([
    [
      'create a partner',
      'POST',
      (): string => '/partners',
      (): object => ({
        name: 'psa nostep',
        maxClients: 1,
        maxAccesses: 1,
        rateKind: 'commission',
        rateBp: 100,
        reason: 'r',
      }),
    ],
    [
      'edit quota and scheme',
      'PATCH',
      (): string => `/partners/${kit.partners.a}`,
      (): object => ({ maxClients: 9, reason: 'r' }),
    ],
    [
      'enter an accrual',
      'POST',
      (): string => `/partners/${kit.partners.a}/accruals`,
      (): object => ({ clientId: 'x', baseKop: 100, reason: 'r' }),
    ],
    [
      'assign a client',
      'POST',
      (): string => '/clients/x/partner',
      (): object => ({ partnerId: kit.partners.a, reason: 'r' }),
    ],
  ] as const)(
    '%s: 403 step_up_required, then it goes through',
    async (_name, method, url, body) => {
      const fresh = await kit.fresh('manager');
      const res = await fresh.call(method, url(), body());
      expect([res.statusCode, errCode(res)]).toEqual([403, 'step_up_required']);
      await fresh.stepUp();
      const after = await fresh.call(method, url(), body());
      // Past the guard: the body or the target is what is refused now, never the code.
      if (after.statusCode === 201 && method === 'POST' && url() === '/partners') {
        kit.extraPartners.push(after.json().id as string);
      }
      expect(after.statusCode).not.toBe(403);
      expect(after.statusCode).toBeLessThan(500);
    },
  );

  it('the shared owner session is not asked while the code is fresh', async () => {
    expect(
      (await owner()('PATCH', `/partners/${kit.partners.b}`, { maxClients: 4, reason: 'r' }))
        .statusCode,
    ).toBe(200);
  });
});

describe('races and a broken plan', () => {
  it('adds a login to a partner deleted at that moment: 404 or 409, never 500', async () => {
    const id = await partner();
    await kit.stepUp('owner');
    const results = await Promise.all([
      owner()('POST', `/partners/${id}/delete`, { reason: 'r' }),
      owner()('POST', `/partners/${id}/users`, {
        email: `race-${Date.now()}@example.org`,
        name: 'Race',
        reason: 'r',
      }),
    ]);
    for (const res of results) expect(res.statusCode).toBeLessThan(500);
  });
});
