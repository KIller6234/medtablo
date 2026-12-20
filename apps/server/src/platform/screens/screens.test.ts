// СА-5 (read only): the screens of every client, for the owner and the manager.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeClientsKit, type ClientsKit } from '../clients/test-support.js';

const TAG = `scr-${randomUUID().slice(0, 8)}`;
let c: ClientsKit;
let a: string;
let b: string;

interface Item {
  id: string;
  name: string;
  client: { id: string; name: string };
  branch: string | null;
  floor: { number: number; name: string } | null;
  status: string;
  device: string | null;
  lastSeenAt: string | null;
}
interface List {
  canUnpair: boolean;
  total: number;
  page: number;
  pageSize: number;
  items: Item[];
}

beforeAll(async () => {
  c = await makeClientsKit('pscreens');
  a = await c.client({ name: `${TAG} Альфа` });
  b = await c.client({ name: `${TAG} Бета` });
  const { db, now } = c.k;
  const branch = await db.branch.create({
    data: { organizationId: a, name: 'Амбулаторія 100%' },
  });
  const floor = await db.floor.create({
    data: { organizationId: a, number: 2, name: 'Педіатрія' },
  });
  const ago = (s: number) => new Date(now() - s * 1000);
  const screen = (organizationId: string, name: string, over: object = {}) =>
    db.screen.create({
      data: { organizationId, name, tokenHash: `${TAG}-${name}`, ...over },
    });
  await screen(a, 'Хол', { branchId: branch.id, floorId: floor.id, lastSeenAt: ago(10) });
  // The database copy of a live screen may be 2 minutes old (the write is throttled).
  await screen(a, 'Реєстратура', { lastSeenAt: ago(150) });
  await screen(b, 'Коридор', { lastSeenAt: ago(600) });
  await screen(b, 'Новий', { pairCode: '987654' });
}, 600_000);
afterAll(async () => {
  await c.close();
});

const list = async (query: string, who: 'owner' | 'manager' = 'owner') => {
  const res = await c.as(who)('GET', `/screens?${query}`);
  expect(res.statusCode).toBe(200);
  return res.json() as List;
};
const names = (l: List) => l.items.map((s) => s.name);

describe('global screens list', () => {
  it('shows client, branch, floor, status and last contact, never the code or the token', async () => {
    const res = await c.as('manager')('GET', `/screens?search=${TAG}`);
    expect(res.body).not.toContain('987654');
    expect(res.body).not.toMatch(/pairCode|tokenHash/);
    expect(res.body).not.toContain(`${TAG}-Хол`);
    const body = res.json() as List;
    expect(names(body)).toEqual(['Реєстратура', 'Хол', 'Коридор', 'Новий']);
    expect(body.items[1]).toEqual({
      id: expect.any(String),
      name: 'Хол',
      appVersion: null,
      client: { id: a, name: `${TAG} Альфа` },
      branch: 'Амбулаторія 100%',
      floor: { number: 2, name: 'Педіатрія' },
      status: 'online',
      device: null,
      lastSeenAt: expect.any(String),
    });
    expect(body.items.map((s) => s.status)).toEqual(['online', 'online', 'offline', 'never']);
    expect(body.items[3]).toMatchObject({ branch: null, floor: null, lastSeenAt: null });
  });

  it('an unpaired screen is "unpaired", never online or offline, even when seen a moment ago', async () => {
    const row = await c.k.db.screen.create({
      data: {
        organizationId: b,
        name: 'Відв’язаний',
        tokenHash: null,
        lastSeenAt: new Date(c.k.now()),
      },
    });
    try {
      const all = await list(`client=${b}`);
      expect(all.items.find((s) => s.name === 'Відв’язаний')?.status).toBe('unpaired');
      expect(names(await list(`client=${b}&status=online`))).not.toContain('Відв’язаний');
      expect(names(await list(`client=${b}&status=offline`))).not.toContain('Відв’язаний');
      expect(JSON.stringify(all)).not.toMatch(/tokenHash/);
    } finally {
      await c.k.db.screen.delete({ where: { id: row.id } });
    }
  });

  it('filters by client and by online / offline (never connected is offline)', async () => {
    expect(names(await list(`client=${b}`))).toEqual(['Коридор', 'Новий']);
    expect(names(await list(`search=${TAG}&status=online`))).toEqual(['Реєстратура', 'Хол']);
    expect(names(await list(`search=${TAG}&status=offline`))).toEqual(['Коридор', 'Новий']);
    expect(names(await list(`client=${a}&status=offline`))).toEqual([]);
    expect(names(await list('client=nobody'))).toEqual([]);
  });

  it('searches screen, branch and floor names; wildcards are plain text', async () => {
    expect(names(await list(`client=${a}&search=хол`))).toEqual(['Хол']);
    expect(names(await list(`client=${a}&search=${encodeURIComponent('100%')}`))).toEqual(['Хол']);
    expect(names(await list(`client=${a}&search=педіатр`))).toEqual(['Хол']);
    expect(names(await list(`client=${a}&search=${encodeURIComponent('%')}`))).toEqual(['Хол']);
    expect(names(await list(`client=${a}&search=_`))).toEqual([]);
  });

  it('tells the owner from the manager whether they may unpair', async () => {
    expect((await list('', 'owner')).canUnpair).toBe(true);
    expect((await list('', 'manager')).canUnpair).toBe(false);
  });

  it('shows the device type a screen reported by its last heartbeat; unknown is null', async () => {
    const token = `st_${randomBytes(32).toString('base64url')}`;
    const row = await c.k.db.screen.create({
      data: {
        organizationId: a,
        name: 'Андроїд',
        tokenHash: createHash('sha256').update(token).digest('hex'),
      },
    });
    try {
      const beat = (client: string) =>
        c.k.app.inject({
          method: 'POST',
          url: '/api/player/heartbeat',
          headers: { authorization: `Bearer ${token}` },
          payload: { v: '1.0.0', mode: 'schedule', client },
        });
      expect((await beat('android')).statusCode).toBe(200);
      const items = (await list(`client=${a}`)).items;
      expect(items.find((s) => s.name === 'Андроїд')?.device).toBe('android');
      expect(items.find((s) => s.name === 'Хол')?.device).toBeNull();
      expect((await beat('browser')).statusCode).toBe(200);
      expect((await list(`client=${a}`)).items.find((s) => s.id === row.id)?.device).toBe(
        'browser',
      );
      expect(JSON.stringify(await list(`client=${a}`))).not.toContain(token);
    } finally {
      await c.k.db.screen.delete({ where: { id: row.id } });
    }
  });

  it('is paginated', async () => {
    const second = await list(`search=${TAG}&pageSize=3&page=2`);
    expect(second).toMatchObject({ total: 4, page: 2, pageSize: 3 });
    expect(names(second)).toEqual(['Новий']);
  });

  it('offers the clients that have screens for the filter', async () => {
    const empty = await c.client({ name: `${TAG} Порожній` });
    const res = await c.as('manager')('GET', '/screens/clients');
    const ids = (res.json() as { items: { id: string }[] }).items.map((o) => o.id);
    expect(ids).toEqual(expect.arrayContaining([a, b]));
    expect(ids).not.toContain(empty);
  });

  it('hides the screens of a deleted client', async () => {
    await c.k.db.organization.update({ where: { id: b }, data: { deletedAt: new Date() } });
    expect(names(await list(`search=${TAG}`))).toEqual(['Реєстратура', 'Хол']);
    await c.k.db.organization.update({ where: { id: b }, data: { deletedAt: null } });
  });

  it.each(['status=never', 'page=0', 'pageSize=101', 'unknown=1', `search=${'x'.repeat(101)}`])(
    '400 for %s',
    async (query) => {
      expect((await c.as('owner')('GET', `/screens?${query}`)).statusCode).toBe(400);
    },
  );

  it('401 anonymous', async () => {
    expect((await c.as(null)('GET', '/screens')).statusCode).toBe(401);
    expect((await c.as(null)('GET', '/screens/clients')).statusCode).toBe(401);
  });
});

describe('unsafe input', () => {
  const NUL = encodeURIComponent(String.fromCharCode(0));
  const RLO = encodeURIComponent(String.fromCharCode(0x202e));

  it.each([`client=${NUL}`, `client=a b`, `search=a${NUL}b`, `search=a${RLO}b`])(
    '400 for %s, never a 500',
    async (query) => {
      expect((await c.as('owner')('GET', `/screens?${query}`)).statusCode).toBe(400);
    },
  );
});
