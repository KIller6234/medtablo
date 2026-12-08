// СА-13: the platform journal, for the owner only, read only.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { purgeAuditLog } from '../../../../../tests/support/purge-platform-audit.js';
import { makeClientsKit, type ClientsKit } from '../clients/test-support.js';

const TAG = `jr-${randomUUID().slice(0, 8)}`;
const STAFF = `${TAG}-staff@platform.test`;
const PARTNER = `${TAG}-partner@partner.test`;
const SUPPORT = 'Підтримка платформи';
let c: ClientsKit;
let org: string;
let supportId: string;

interface Item {
  id: string;
  at: string;
  actor: string;
  actorType: string;
  impersonatedBy: string | null;
  action: string;
  client: { id: string; name: string } | null;
  reason: string | null;
  before: unknown;
  after: unknown;
  details: unknown;
}
interface List {
  total: number;
  page: number;
  pageSize: number;
  items: Item[];
}

beforeAll(async () => {
  c = await makeClientsKit('pjournal');
  org = await c.client({ name: `${TAG} клініка` });
  supportId = (await c.k.user('support', 'support')).id;
  const add = (action: string, at: string, over: object) =>
    c.k.db.auditLog.create({
      data: {
        action: `${TAG}.${action}`,
        actor: STAFF,
        organizationId: org,
        createdAt: new Date(at),
        ...over,
      },
    });
  // Kyiv is UTC+3 on 2026-07-10: the day starts at 21:00Z of the 9th.
  await add('before', '2026-07-09T20:59:59.999Z', { actorType: 'platform' });
  await add('first', '2026-07-09T21:00:00.000Z', {
    actorType: 'platform',
    before: { status: 'active' },
    after: { status: 'suspended' },
    reason: 'борг',
  });
  await add('partner', '2026-07-10T12:00:00.000Z', { actorType: 'partner', actor: PARTNER });
  await add('support', '2026-07-10T20:59:59.999Z', {
    actorType: 'client',
    actor: SUPPORT,
    impersonatedBy: supportId,
    details: { method: 'PATCH' },
  });
  await add('after', '2026-07-10T21:00:00.000Z', {
    actorType: 'platform',
    organizationId: null,
  });
  // The clinic's own work and system events are not the platform's journal.
  await add('client', '2026-07-10T10:00:00.000Z', { actorType: 'client', actor: STAFF });
  await add('system', '2026-07-10T10:00:00.000Z', { actorType: 'system', actor: STAFF });
}, 600_000);
afterAll(async () => {
  await purgeAuditLog(c.k.db, [], [STAFF]);
  await c.close();
});

const list = async (query: string) => {
  const res = await c.as('owner')('GET', `/journal?${query}`);
  expect(res.statusCode).toBe(200);
  return res.json() as List;
};
const actions = (l: List) => l.items.map((r) => r.action.replace(`${TAG}.`, ''));
const day = 'from=2026-07-10&to=2026-07-10';

describe('platform journal', () => {
  it('is for the owner only', async () => {
    for (const url of ['/journal', '/journal/options']) {
      expect((await c.as(null)('GET', url)).statusCode).toBe(401);
      expect((await c.as('manager')('GET', url)).statusCode).toBe(403);
    }
  });

  it('takes whole Europe/Kyiv days, newest first', async () => {
    expect(actions(await list(day))).toEqual(['support', 'partner', 'first']);
    expect(actions(await list(`client=${org}&to=2026-07-09`))).toEqual(['before']);
    expect(actions(await list(`actor=${TAG}&from=2026-07-11&to=2026-07-11`))).toEqual(['after']);
  });

  it('shows who, for which client, before, after and why', async () => {
    const [support, , first] = (await list(day)).items;
    expect(first).toEqual({
      id: expect.any(String),
      at: '2026-07-09T21:00:00.000Z',
      actor: STAFF,
      actorType: 'platform',
      impersonatedBy: null,
      action: `${TAG}.first`,
      client: { id: org, name: `${TAG} клініка` },
      reason: 'борг',
      before: { status: 'active' },
      after: { status: 'suspended' },
      details: null,
    });
    expect(support).toMatchObject({
      actor: SUPPORT,
      actorType: 'client',
      impersonatedBy: c.k.email('support'),
      details: { method: 'PATCH' },
    });
  });

  it('filters by actor (also the support user), action, client and actor type', async () => {
    expect(actions(await list(`${day}&actor=${TAG.toUpperCase()}-partner`))).toEqual(['partner']);
    expect(actions(await list(`${day}&actor=pjournal-support`))).toEqual(['support']);
    expect(actions(await list(`action=${TAG}.first`))).toEqual(['first']);
    expect(actions(await list(`${day}&client=${org}&actorType=partner`))).toEqual(['partner']);
    expect(actions(await list(`${day}&client=nobody`))).toEqual([]);
    // The filters only narrow: asking for the clinic's rows shows the support session alone.
    expect(actions(await list(`${day}&actorType=client`))).toEqual(['support']);
    expect(actions(await list(`${day}&actorType=system`))).toEqual([]);
    expect(actions(await list(`action=${TAG}.client`))).toEqual([]);
  });

  it('is paginated', async () => {
    const second = await list(`${day}&pageSize=2&page=2`);
    expect(second).toMatchObject({ total: 3, page: 2, pageSize: 2 });
    expect(actions(second)).toEqual(['first']);
  });

  it('offers the actions and clients of the journal', async () => {
    const res = await c.as('owner')('GET', '/journal/options');
    const body = res.json() as { actions: string[]; clients: { id: string }[] };
    expect(body.actions).toEqual(expect.arrayContaining([`${TAG}.first`, `${TAG}.support`]));
    expect(body.actions).not.toContain(`${TAG}.client`);
    expect(body.actions).not.toContain(`${TAG}.system`);
    expect(body.clients.map((o) => o.id)).toContain(org);
  });

  it.each([
    'from=2026-02-30',
    'to=yesterday',
    'from=2026-07-11&to=2026-07-10',
    'actorType=robot',
    'page=0',
    'pageSize=101',
    'unknown=1',
  ])('400 for %s', async (query) => {
    expect((await c.as('owner')('GET', `/journal?${query}`)).statusCode).toBe(400);
  });

  it('has no way to change or remove a row', () => {
    const methods = c.k.app.routeTable
      .filter((r) => r.url.startsWith('/api/platform/journal'))
      .map((r) => r.method);
    expect(new Set(methods)).toEqual(new Set(['GET', 'HEAD']));
  });
});

describe('unsafe input and the offset cap', () => {
  const NUL = encodeURIComponent(String.fromCharCode(0));
  const RLO = encodeURIComponent(String.fromCharCode(0x202e));

  it.each([`actor=a${NUL}b`, `actor=a${RLO}b`, `action=a${NUL}`, `action=a b`, `client=${NUL}`])(
    '400 for %s, never a 500',
    async (query) => {
      expect((await c.as('owner')('GET', `/journal?${query}`)).statusCode).toBe(400);
    },
  );

  it('keeps the offset within 100 000 rows', async () => {
    expect((await c.as('owner')('GET', '/journal?page=1000&pageSize=100')).statusCode).toBe(200);
    expect((await c.as('owner')('GET', '/journal?page=1001&pageSize=100')).statusCode).toBe(400);
    expect((await c.as('owner')('GET', '/journal?page=100001')).statusCode).toBe(400);
  });
});
