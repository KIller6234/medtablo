// СА-2: clients list, creation, card, history, caps and address, branches, the clinic owner.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { writePlatformAudit } from '../audit.js';
import { invalidateEntitlements } from '../entitlements/index.js';
import { errCode } from '../test-kit.js';
import { makeClientsKit, PUBLIC_URL, type ClientsKit } from './test-support.js';

vi.mock('../entitlements/index.js', async (original) => ({
  ...(await original<typeof import('../entitlements/index.js')>()),
  invalidateEntitlements: vi.fn(),
}));

const PREFIX = 'pclients';
let kit: ClientsKit;
beforeAll(async () => {
  kit = await makeClientsKit(PREFIX);
}, 600_000);
afterAll(async () => {
  await kit.close();
});
beforeEach(() => vi.mocked(invalidateEntitlements).mockClear());

const owner = () => kit.as('owner');
const journal = (organizationId: string, action?: string) =>
  kit.k.db.auditLog.findMany({
    where: { organizationId, actorType: 'platform', ...(action ? { action } : {}) },
    orderBy: { createdAt: 'asc' },
  });
const card = async (id: string) => (await owner()('GET', `/clients/${id}`)).json();
const user = (organizationId: string, role: 'owner' | 'admin' | 'editor' | 'viewer') =>
  kit.k.db.user.create({
    data: {
      organizationId,
      login: `${PREFIX}-${randomUUID().slice(0, 12)}`,
      name: role,
      role,
      passwordHash: 'argon-hash-never-returned',
    },
  });

describe('create', () => {
  it('creates the organization with what the cabinet and the boards expect', async () => {
    const res = await kit.as('manager')('POST', '/clients', {
      name: '  Міська поліклініка № 3 ',
      edrpou: '12345678',
      region: 13,
      contacts: { person: 'Олена Коваль', phone: '+380 44 000 00 00', email: 'o@example.org' },
      reason: 'договір 7',
    });
    expect(res.statusCode).toBe(201);
    const { id } = res.json();
    kit.created.push(id);

    const org = await kit.k.db.organization.findUniqueOrThrow({
      where: { id },
      include: { languages: { orderBy: { code: 'asc' } }, settings: true },
    });
    expect(org).toMatchObject({ name: 'Міська поліклініка № 3', region: 13, edrpou: '12345678' });
    expect(org.uuid).toMatch(/^[0-9a-f-]{36}$/);
    expect(org.languages.map((l) => [l.code, l.builtin, l.enabled, l.strings])).toEqual([
      ['en', true, true, {}],
      ['uk', true, true, {}],
    ]);
    expect(org.settings).toMatchObject({
      langRotation: { langs: ['uk', 'en'] },
      alerts: { oblast: 13 },
      queue: {},
    });

    const [row] = await journal(id);
    expect(row).toMatchObject({
      action: 'client.create',
      entity: 'organization',
      entityId: id,
      reason: 'договір 7',
      before: null,
      after: { name: 'Міська поліклініка № 3', region: 13, edrpou: '12345678' },
    });
  });

  it.each<[string, object]>([
    ['no reason', { name: 'x', region: 1 }],
    ['blank reason', { name: 'x', region: 1, reason: '  ' }],
    ['blank name', { name: ' ', region: 1, reason: 'r' }],
    ['long name', { name: 'я'.repeat(121), region: 1, reason: 'r' }],
    ['bidi in name', { name: 'a‮b', region: 1, reason: 'r' }],
    ['no region', { name: 'x', reason: 'r' }],
    ['region 27', { name: 'x', region: 27, reason: 'r' }],
    ['short edrpou', { name: 'x', region: 1, edrpou: '1234567', reason: 'r' }],
    ['bad email', { name: 'x', region: 1, contacts: { email: 'no' }, reason: 'r' }],
    ['unknown key', { name: 'x', region: 1, uuid: 'mine', reason: 'r' }],
  ])('400: %s', async (_name, body) => {
    const before = await kit.k.db.organization.count();
    expect((await owner()('POST', '/clients', body)).statusCode).toBe(400);
    expect(await kit.k.db.organization.count()).toBe(before);
  });

  it('401 without a session', async () => {
    const res = await kit.as(null)('POST', '/clients', { name: 'x', region: 1, reason: 'r' });
    expect(res.statusCode).toBe(401);
  });
});

describe('list', () => {
  const tag = randomUUID().slice(0, 8);
  let a: string;
  let b: string;
  beforeAll(async () => {
    a = await kit.client({ name: `Лікарня ${tag} А`, edrpou: '87654321', region: 3 });
    b = await kit.client({ name: `Лікарня ${tag} Б`, region: 4 });
    await kit.k.db.entitlement.create({
      data: {
        organizationId: a,
        productCode: 'medical',
        limits: { screens: 1, branches: 1, users: 1 },
        kind: 'no_subscription',
        startsAt: new Date('2026-01-01T00:00:00Z'),
        status: 'active',
        createdBy: 'system',
      },
    });
    await kit.k.db.entitlement.create({
      data: {
        organizationId: b,
        productCode: 'medical',
        limits: { screens: 1, branches: 1, users: 1 },
        startsAt: new Date('2026-01-01T00:00:00Z'),
        endsAt: new Date('2027-01-31T21:59:59.999Z'),
        status: 'suspended',
        createdBy: 'system',
      },
    });
  });

  const list = async (query: string) => {
    const res = await owner()('GET', `/clients?${query}`);
    expect(res.statusCode).toBe(200);
    return res.json() as {
      total: number;
      page: number;
      items: { id: string; accesses: object[] }[];
    };
  };
  const ids = async (query: string) => (await list(query)).items.map((i) => i.id);
  const q = (text: string) => `search=${encodeURIComponent(text)}`;

  it('searches by name (any case) and by EDRPOU', async () => {
    expect(await ids(q(`лікарня ${tag}`))).toEqual([a, b]);
    expect(await ids(q('87654321'))).toEqual([a]);
    expect(await ids(q(`нема ${tag}`))).toEqual([]);
  });

  it('treats % and _ as text', async () => {
    expect(await ids(q('%'))).toEqual([]);
    expect(await ids(q(`Лікарня_${tag}`))).toEqual([]);
  });

  it('filters by region, product and entitlement status together', async () => {
    const base = q(tag);
    expect(await ids(`${base}&region=3`)).toEqual([a]);
    expect(await ids(`${base}&product=medical`)).toEqual([a, b]);
    expect(await ids(`${base}&product=sport`)).toEqual([]);
    expect(await ids(`${base}&status=suspended`)).toEqual([b]);
    expect(await ids(`${base}&status=active&product=medical`)).toEqual([a]);
    expect(await ids(`${base}&status=closed`)).toEqual([]);
  });

  it('paginates and shows the accesses of each client', async () => {
    const first = await list(`${q(tag)}&pageSize=1`);
    expect(first).toMatchObject({ total: 2, page: 1 });
    expect(first.items.map((i) => i.id)).toEqual([a]);
    expect(first.items[0]!.accesses).toEqual([
      { productCode: 'medical', status: 'active', kind: 'no_subscription', endsOn: null },
    ]);
    const second = await list(`${q(tag)}&pageSize=1&page=2`);
    expect(second.items.map((i) => i.id)).toEqual([b]);
    expect(second.items[0]!.accesses).toMatchObject([{ endsOn: '2027-01-31' }]);
    expect((await list(`${q(tag)}&page=9`)).items).toEqual([]);
  });

  it('does not show deleted organizations', async () => {
    const gone = await kit.client({ name: `Лікарня ${tag} Я` });
    await kit.k.db.organization.update({ where: { id: gone }, data: { deletedAt: new Date() } });
    expect(await ids(q(tag))).toEqual([a, b]);
    expect((await owner()('GET', `/clients/${gone}`)).statusCode).toBe(404);
  });

  it.each(['page=0', 'pageSize=101', 'region=27', 'status=paid', 'extra=1'])(
    '400 for %s',
    async (query) => {
      expect((await owner()('GET', `/clients?${query}`)).statusCode).toBe(400);
    },
  );

  it('offers the regions, products and plans for the forms', async () => {
    const options = (await kit.as('manager')('GET', '/clients/options')).json();
    expect(options.regions).toHaveLength(27);
    expect(options.today).toBe('2026-12-08');
    expect(options.products).toContainEqual({
      code: 'medical',
      name: 'МедТабло',
      status: 'on_sale',
    });
    expect(Array.isArray(options.plans)).toBe(true);
  });
});

describe('card', () => {
  it('shows branches, screens and users without any secret', async () => {
    const id = await kit.client();
    const other = await kit.client();
    const branch = await kit.k.db.branch.create({
      data: { organizationId: id, name: 'Корпус 2', address: 'вул. Лісова, 1' },
    });
    await kit.k.db.branch.create({ data: { organizationId: other, name: 'Чужа' } });
    await kit.k.db.screen.create({
      data: {
        organizationId: id,
        name: 'Хол',
        branchId: branch.id,
        pairCode: '987001',
        tokenHash: `${PREFIX}-token-hash-${id}`,
      },
    });
    await user(id, 'admin');
    await user(other, 'admin');

    const res = await kit.as('manager')('GET', `/clients/${id}`);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.branches).toEqual([{ id: branch.id, name: 'Корпус 2', address: 'вул. Лісова, 1' }]);
    expect(body.screens).toEqual([
      expect.objectContaining({
        name: 'Хол',
        branchId: branch.id,
        floor: null,
        paired: true,
        lastSeenAt: null,
      }),
    ]);
    expect(body.users).toHaveLength(1);
    expect(Object.keys(body.users[0]).sort()).toEqual(['id', 'login', 'name', 'role']);
    expect(res.body).not.toMatch(/pairCode|tokenHash|passwordHash|987001|token-hash|argon/);
    expect(body.addresses).toEqual({
      uuid: `${PUBLIC_URL}/organization/${body.client.uuid}`,
      slug: null,
    });
  });

  it('404 for an unknown client', async () => {
    expect((await owner()('GET', '/clients/nope')).statusCode).toBe(404);
    expect((await owner()('GET', '/clients/nope/history')).statusCode).toBe(404);
  });
});

describe('short address on creation', () => {
  const make = async (over: object = {}) => {
    const res = await owner()('POST', '/clients', {
      name: 'Клініка',
      region: 1,
      reason: 'r',
      ...over,
    });
    if (res.statusCode === 201) kit.created.push(res.json().id);
    return res;
  };
  const slugOf = async (id: string) =>
    (await kit.k.db.organization.findUniqueOrThrow({ where: { id } })).slug;

  it('is not made up: without one the client has none', async () => {
    const res = await make();
    expect(res.statusCode).toBe(201);
    expect(await slugOf(res.json().id)).toBeNull();
  });

  it('keeps a typed address and refuses a taken one, also at once', async () => {
    const slug = `z${randomUUID().slice(0, 8)}`;
    const both = await Promise.all([make({ slug }), make({ slug })]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    expect(errCode(both.find((r) => r.statusCode === 409)!)).toBe('slug_taken');
    const won = both.find((r) => r.statusCode === 201)!.json().id;
    expect(await slugOf(won)).toBe(slug);
    const [row] = await journal(won, 'client.create');
    expect(row?.after).toMatchObject({ slug });
  });

  it.each(['verify-email', 'login', 'impersonate', 'invite', 'reset-password', 'Ab'])(
    'refuses %s',
    async (slug) => {
      expect((await make({ slug })).statusCode).toBe(400);
    },
  );
});

describe('caps and slug', () => {
  const body = (over: object = {}) => ({
    maxBranches: 2,
    maxScreens: 5,
    maxUsers: null,
    slug: null,
    reason: 'contract',
    ...over,
  });

  it('saves them with before and after, and drops the entitlement cache', async () => {
    const id = await kit.client();
    const slug = `clinic-${randomUUID().slice(0, 8)}`;
    const res = await kit.as('manager')('PATCH', `/clients/${id}/limits`, body({ slug }));
    expect(res.statusCode).toBe(200);
    expect(invalidateEntitlements).toHaveBeenCalledWith(id);
    const view = await card(id);
    expect(view.client).toMatchObject({ maxBranches: 2, maxScreens: 5, maxUsers: null, slug });
    expect(view.addresses.slug).toBe(`${PUBLIC_URL}/organization/${slug}`);
    const [row] = await journal(id, 'client.limits');
    expect(row).toMatchObject({
      reason: 'contract',
      before: { maxBranches: null, maxScreens: null, maxUsers: null, slug: null },
      after: { maxBranches: 2, maxScreens: 5, maxUsers: null, slug },
    });

    const other = await kit.client();
    const taken = await owner()('PATCH', `/clients/${other}/limits`, body({ slug }));
    expect([taken.statusCode, errCode(taken)]).toEqual([409, 'slug_taken']);
    expect(await journal(other, 'client.limits')).toEqual([]);
  });

  it('writes nothing when nothing changes', async () => {
    const id = await kit.client();
    const res = await owner()(
      'PATCH',
      `/clients/${id}/limits`,
      body({ maxBranches: null, maxScreens: null }),
    );
    expect(res.statusCode).toBe(200);
    expect(await journal(id, 'client.limits')).toEqual([]);
  });

  it.each<[string, object]>([
    ['no reason', { reason: undefined }],
    ['negative cap', { maxScreens: -1 }],
    ['fraction', { maxUsers: 1.5 }],
    ['upper case slug', { slug: 'Clinic' }],
    ['short slug', { slug: 'ab' }],
    ['uuid slug', { slug: '12345678-1234-1234-1234-123456789012' }],
    ['reserved slug', { slug: 'assets' }],
    ['reserved slug of the support entrance', { slug: 'impersonate' }],
    ['double hyphen', { slug: 'a--b' }],
    ['missing field', { maxUsers: undefined }],
  ])('400: %s', async (_name, over) => {
    const id = await kit.client();
    expect((await owner()('PATCH', `/clients/${id}/limits`, body(over))).statusCode).toBe(400);
    expect(await journal(id, 'client.limits')).toEqual([]);
    expect(invalidateEntitlements).not.toHaveBeenCalled();
  });
});

describe('branches', () => {
  it('creates and renames with the journal', async () => {
    const id = await kit.client();
    const made = await owner()('POST', `/clients/${id}/branches`, {
      name: 'Амбулаторія',
      address: 'с. Гора',
      reason: 'new building',
    });
    expect(made.statusCode).toBe(201);
    const branchId = made.json().id as string;
    const renamed = await kit.as('manager')('PATCH', `/clients/${id}/branches/${branchId}`, {
      name: 'Амбулаторія № 1',
      address: 'с. Гора',
      reason: 'renamed',
    });
    expect(renamed.statusCode).toBe(200);
    expect((await card(id)).branches).toMatchObject([{ name: 'Амбулаторія № 1' }]);
    expect(invalidateEntitlements).toHaveBeenCalledWith(id);
    const rows = await journal(id);
    expect(rows.slice(1)).toMatchObject([
      { action: 'branch.create', entityId: branchId, after: { name: 'Амбулаторія' } },
      {
        action: 'branch.update',
        entityId: branchId,
        reason: 'renamed',
        before: { name: 'Амбулаторія' },
        after: { name: 'Амбулаторія № 1' },
      },
    ]);
  });

  it('does not rename a branch of another client', async () => {
    const [id, other] = [await kit.client(), await kit.client()];
    const foreign = await kit.k.db.branch.create({
      data: { organizationId: other, name: 'Чужа' },
    });
    const res = await owner()('PATCH', `/clients/${id}/branches/${foreign.id}`, {
      name: 'моя',
      address: '',
      reason: 'r',
    });
    expect(res.statusCode).toBe(404);
    expect(await kit.k.db.branch.findUnique({ where: { id: foreign.id } })).toMatchObject({
      name: 'Чужа',
    });
  });

  it('400 without a reason', async () => {
    const id = await kit.client();
    const res = await owner()('POST', `/clients/${id}/branches`, { name: 'x', address: '' });
    expect(res.statusCode).toBe(400);
    const branch = await kit.k.db.branch.create({ data: { organizationId: id, name: 'B' } });
    const renamed = await owner()('PATCH', `/clients/${id}/branches/${branch.id}`, {
      name: 'C',
      address: '',
    });
    expect(renamed.statusCode).toBe(400);
  });

  const add = (id: string, name: string) =>
    owner()('POST', `/clients/${id}/branches`, { name, address: '', reason: 'r' });

  it('stops at the cap of the client, also for two requests at once', async () => {
    const id = await kit.client();
    await kit.k.db.organization.update({ where: { id }, data: { maxBranches: 1 } });
    const results = await Promise.all([add(id, 'one'), add(id, 'two')]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    expect(errCode(results.find((r) => r.statusCode === 409)!)).toBe('limit_reached');
    expect(await kit.k.db.branch.count({ where: { organizationId: id } })).toBe(1);
    expect(await journal(id, 'branch.create')).toHaveLength(1);
  });

  it('stops at the limit of the access', async () => {
    const id = await kit.client();
    await kit.k.db.entitlement.create({
      data: {
        organizationId: id,
        productCode: 'medical',
        limits: { screens: 1, branches: 0, users: 1 },
        startsAt: new Date('2026-01-01T00:00:00Z'),
        endsAt: new Date('2027-01-01T00:00:00Z'),
        status: 'active',
        createdBy: 'system',
      },
    });
    const res = await add(id, 'one');
    expect([res.statusCode, errCode(res)]).toEqual([409, 'limit_reached']);
  });
});

describe('clinic owner', () => {
  // ADR 0038: appointing an owner of a clinic needs a fresh authenticator code.
  const appoint = async (id: string, userId: string, reason: string | undefined = 'letter 5') => {
    await kit.stepUp('owner');
    return owner()('POST', `/clients/${id}/owner`, { userId, ...(reason ? { reason } : {}) });
  };
  const roles = async (organizationId: string) =>
    Object.fromEntries(
      (await kit.k.db.user.findMany({ where: { organizationId } })).map((u) => [u.id, u.role]),
    );

  it('appoints the first owner from the administrators, then transfers', async () => {
    const id = await kit.client();
    const first = await user(id, 'admin');
    const second = await user(id, 'admin');
    await kit.k.db.session.create({
      data: {
        organizationId: id,
        userId: first.id,
        tokenHash: `${PREFIX}-${randomUUID()}`,
        expiresAt: new Date('2027-01-01T00:00:00Z'),
      },
    });

    expect((await appoint(id, first.id)).statusCode).toBe(200);
    expect(await roles(id)).toEqual({ [first.id]: 'owner', [second.id]: 'admin' });
    expect(await kit.k.db.session.count({ where: { userId: first.id } })).toBe(0);

    expect((await appoint(id, second.id, 'left the clinic')).statusCode).toBe(200);
    expect(await roles(id)).toEqual({ [first.id]: 'admin', [second.id]: 'owner' });
    const rows = await journal(id, 'client.owner');
    expect(rows).toMatchObject([
      { reason: 'letter 5', before: { ownerLogin: null }, after: { ownerLogin: first.login } },
      {
        reason: 'left the clinic',
        before: { ownerLogin: first.login },
        after: { ownerLogin: second.login },
      },
    ]);
  });

  it('refuses a non-administrator, the current owner and a user of another client', async () => {
    const [id, other] = [await kit.client(), await kit.client()];
    const boss = await user(id, 'owner');
    const editor = await user(id, 'editor');
    const foreign = await user(other, 'admin');
    expect(errCode(await appoint(id, editor.id))).toBe('not_admin');
    expect(errCode(await appoint(id, boss.id))).toBe('already_owner');
    expect((await appoint(id, foreign.id)).statusCode).toBe(404);
    expect((await appoint(id, editor.id, '')).statusCode).toBe(400);
    expect((await roles(other))[foreign.id]).toBe('admin');
    expect((await roles(id))[boss.id]).toBe('owner');
    expect(await journal(id, 'client.owner')).toEqual([]);
  });
});

describe('history', () => {
  it('shows the changes of this client only, without IPs or sign-in events', async () => {
    const id = await kit.client();
    await owner()('POST', `/clients/${id}/branches`, { name: 'A', address: '', reason: 'one' });
    await kit.k.db.auditLog.create({
      data: {
        actorType: 'platform',
        actor: 'someone@platform.test',
        action: 'impersonation.start',
        organizationId: id,
        ip: '10.0.0.1',
      },
    });
    await kit.client();
    const res = await kit.as('manager')('GET', `/clients/${id}/history`);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.total).toBe(2);
    expect(body.items.map((i: { action: string }) => i.action).sort()).toEqual([
      'branch.create',
      'client.create',
    ]);
    expect(body.items[0]).toMatchObject({ actor: kit.k.email('owner') });
    expect(res.body).not.toMatch(/"ip"|10\.0\.0\.1/);
  });
});

describe('two closed accesses of one product', () => {
  it('lists the client once, with its latest closed access, for status=closed', async () => {
    const tag = randomUUID().slice(0, 8);
    const id = await kit.client({ name: `Двічі закрита ${tag}` });
    for (const endsAt of ['2026-02-01T12:00:00Z', '2026-05-01T12:00:00Z']) {
      await kit.k.db.entitlement.create({
        data: {
          organizationId: id,
          productCode: 'medical',
          limits: { screens: 1, branches: 1, users: 1 },
          startsAt: new Date('2026-01-01T00:00:00Z'),
          endsAt: new Date(endsAt),
          status: 'closed',
          createdBy: 'system',
        },
      });
    }
    const url = `/clients?search=${encodeURIComponent(tag)}&product=medical`;
    const closed = await owner()('GET', `${url}&status=closed`);
    expect(closed.statusCode).toBe(200);
    const items = (closed.json() as { items: { id: string; accesses: object[] }[] }).items;
    expect(items.map((i) => i.id)).toEqual([id]);
    expect(items[0]!.accesses).toMatchObject([{ status: 'closed', endsOn: '2026-05-01' }]);
    // Without the status a closed access does not count: the client is not in the list.
    const open = await owner()('GET', url);
    expect((open.json() as { items: unknown[] }).items).toEqual([]);
  });
});

describe('closed access and the list filters', () => {
  const tag = randomUUID().slice(0, 8);
  let gone: string;
  let renewed: string;
  const access = (organizationId: string, status: 'active' | 'closed', endsAt: string) =>
    kit.k.db.entitlement.create({
      data: {
        organizationId,
        productCode: 'medical',
        limits: { screens: 1, branches: 1, users: 1 },
        startsAt: new Date('2026-01-01T00:00:00Z'),
        endsAt: new Date(endsAt),
        status,
        createdBy: 'system',
      },
    });
  beforeAll(async () => {
    gone = await kit.client({ name: `Закрита ${tag} А` });
    renewed = await kit.client({ name: `Закрита ${tag} Б` });
    await access(gone, 'closed', '2026-03-01T12:00:00Z');
    await access(renewed, 'closed', '2026-02-01T12:00:00Z');
    await access(renewed, 'closed', '2026-04-01T12:00:00Z');
    await access(renewed, 'active', '2027-01-01T12:00:00Z');
  });
  const list = async (query: string) => {
    const res = await owner()('GET', `/clients?search=${encodeURIComponent(tag)}${query}`);
    expect(res.statusCode).toBe(200);
    return (res.json() as { items: { id: string; accesses: object[] }[] }).items;
  };

  it('ignores closed accesses without an explicit status', async () => {
    expect((await list('&product=medical')).map((i) => i.id)).toEqual([renewed]);
    expect((await list('')).map((i) => i.accesses.length)).toEqual([0, 1]);
  });

  it('shows the closed access itself, the latest one, for status=closed', async () => {
    const items = await list('&status=closed&product=medical');
    expect(items.map((i) => i.id)).toEqual([gone, renewed]);
    expect(items.map((i) => i.accesses)).toMatchObject([
      [{ status: 'closed', endsOn: '2026-03-01' }],
      [{ status: 'closed', endsOn: '2026-04-01' }],
    ]);
  });

  it('keeps the branch cap of the client when the access is closed', async () => {
    await kit.k.db.organization.update({ where: { id: gone }, data: { maxBranches: 1 } });
    const add = (name: string) =>
      owner()('POST', `/clients/${gone}/branches`, { name, address: '', reason: 'r' });
    expect((await add('one')).statusCode).toBe(201);
    const res = await add('two');
    expect([res.statusCode, errCode(res)]).toEqual([409, 'limit_reached']);
  });
});

describe('unsafe characters', () => {
  const NUL = String.fromCharCode(0);
  const RLO = String.fromCharCode(0x202e);
  const bad = encodeURIComponent(NUL);

  it.each([
    `/clients?search=a${bad}b`,
    `/clients?search=a${encodeURIComponent(RLO)}b`,
    `/clients?product=${bad}`,
    `/clients/${bad}`,
    `/clients/a${bad}/history`,
  ])('400 for GET %s', async (url) => {
    expect((await owner()('GET', url)).statusCode).toBe(400);
  });

  it('400 for ids with such characters in an address or a body', async () => {
    const id = await kit.client();
    await kit.stepUp('owner');
    const branch = { name: 'n', address: '', reason: 'r' };
    const status = { status: 'suspended', reason: 'r' };
    const grant = {
      productCode: 'medical',
      planId: null,
      kind: 'no_subscription',
      status: 'active',
      startsOn: '2026-12-08',
      endsOn: null,
      limits: { screens: 1, branches: 1, users: 1 },
      options: [],
      branchIds: [],
      priceKop: 0,
      discountPct: 0,
      note: '',
      reason: 'r',
    };
    for (const [method, url, body] of [
      ['PATCH', `/clients/${id}/branches/${bad}`, branch],
      ['POST', `/clients/${id}/entitlements/${bad}/status`, status],
      ['POST', `/clients/${id}/owner`, { userId: NUL, reason: 'r' }],
      ['POST', `/clients/${id}/entitlements`, { ...grant, planId: `p${NUL}` }],
      ['POST', `/clients/${id}/entitlements`, { ...grant, productCode: `m${NUL}` }],
      ['POST', `/clients/${id}/entitlements`, { ...grant, branchIds: [NUL] }],
    ] as const) {
      expect((await owner()(method, url, body)).statusCode, url).toBe(400);
    }
  });

  it.each([NUL, RLO, String.fromCharCode(7), String.fromCharCode(0x200b)])(
    'keeps a reason with an unsafe character out of the journal (%#)',
    async (char) => {
      const id = await kit.client();
      const res = await owner()('POST', `/clients/${id}/branches`, {
        name: 'n',
        address: '',
        reason: `paid${char}invoice`,
      });
      expect(res.statusCode).toBe(400);
      expect(await journal(id, 'branch.create')).toEqual([]);
      expect(await kit.k.db.branch.count({ where: { organizationId: id } })).toBe(0);
    },
  );

  it('allows line breaks in a reason', async () => {
    const id = await kit.client({ reason: 'one\r\n\ttwo' });
    expect((await journal(id, 'client.create'))[0]!.reason).toBe('one\r\n\ttwo');
  });

  it('the journal writer refuses such a reason by itself', async () => {
    await expect(
      writePlatformAudit(kit.k.db, {
        actor: { id: '', email: kit.k.email('owner') },
        ip: null,
        action: 'test.unsafe',
        entity: 'organization',
        reason: `a${RLO}b`,
      }),
    ).rejects.toMatchObject({ statusCode: 400 });
  });
});

describe('contacts in the journal', () => {
  it('records which contact fields were set, not their values', async () => {
    const contacts = { person: 'Olena Test', phone: '', email: 'contact@clinic.example' };
    const id = await kit.client({ contacts });
    const [row] = await journal(id, 'client.create');
    expect(row!.after).toMatchObject({ contacts: ['person', 'email'] });
    expect(JSON.stringify(row)).not.toMatch(/Olena|contact@clinic/);
    expect((await card(id)).client.contacts).toEqual({
      person: 'Olena Test',
      email: 'contact@clinic.example',
    });
  });
});
