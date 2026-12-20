// Screens block (P3.8/P3.9): device report (platform, APK version), screen groups and bulk actions:
// roles, branch limit (КК-6, ADR 0041), isolation of organizations, all-or-nothing, journal.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { errCode, makeKit, type Kit } from './test-kit.js';

let k: Kit;
const br = { a: '', b: '' };
const fl = { a: '', b: '' };
const orgs = () => ({ organizationId: { in: [k.ids.org, k.ids.other] } });
const wipe = async () => {
  await k.db.screen.deleteMany({ where: orgs() });
  await k.db.screenGroup.deleteMany({ where: orgs() });
  await k.db.floor.deleteMany({ where: orgs() });
  await k.db.branch.deleteMany({ where: orgs() });
  await k.db.user.updateMany({ where: orgs(), data: { branchIds: [] } });
};

beforeAll(async () => {
  k = await makeKit({ prefix: 'scr-grp' });
}, 600_000);
beforeEach(async () => {
  await wipe();
  await k.reset();
  const branch = async (name: string) => {
    const row = await k.db.branch.create({ data: { organizationId: k.ids.org, name } });
    await new Promise((r) => setTimeout(r, 5));
    return row.id;
  };
  br.a = await branch('A');
  br.b = await branch('B');
  for (const [key, number] of [
    ['a', 1],
    ['b', 2],
  ] as const) {
    fl[key] = (
      await k.db.floor.create({ data: { organizationId: k.ids.org, number, branchId: br[key] } })
    ).id;
  }
});
afterAll(async () => {
  await wipe();
  await k.close();
});

const limitToB = () =>
  k.db.user.updateMany({
    where: { organizationId: k.ids.org, role: { in: ['editor', 'viewer'] } },
    data: { branchIds: [br.b] },
  });
const screen = (name: string, floorId: string | null, extra: object = {}) =>
  k.db.screen.create({
    data: {
      organizationId: k.ids.org,
      name,
      floorId,
      tokenHash: `h-${name}-${Math.random()}`,
      ...extra,
    },
  });
const group = async (name: string, who = 'admin') => {
  const res = await k.call('POST', '/api/screen-groups', who, { name });
  expect(res.statusCode).toBe(201);
  return (res.json() as { id: string }).id;
};
const row = (id: string) => k.db.screen.findUniqueOrThrow({ where: { id } });
const listed = async (who = 'admin') =>
  (await k.call('GET', '/api/screens', who)).json() as {
    items: {
      id: string;
      client: string | null;
      appVersion: string | null;
      groupId: string | null;
    }[];
  };
const journal = (action: string) =>
  k.db.auditLog.findMany({ where: { organizationId: k.ids.org, action } });

const beat = (token: string, extra: object) =>
  k.player('POST', '/api/player/heartbeat', {
    token,
    payload: { v: '1.0.0', mode: 'schedule', client: 'android', ...extra },
  });

describe('device report', () => {
  it('keeps platform and APK version in the database, so a restart does not lose them', async () => {
    const s = await k.pairScreen();
    expect((await beat(s.token, { appVersion: '0.2.0' })).statusCode).toBe(200);
    expect(await row(s.id)).toMatchObject({ clientKind: 'android', appVersion: '0.2.0' });
    expect((await listed()).items[0]).toMatchObject({ client: 'android', appVersion: '0.2.0' });
    k.app.screenControl.revoked(s.id, null); // forgets the in-memory liveness, like a restart
    expect((await listed()).items[0]).toMatchObject({ client: 'android', appVersion: '0.2.0' });
  });

  it('writes a changed version at once, not only after the flush interval', async () => {
    const s = await k.pairScreen();
    await beat(s.token, { appVersion: '0.2.0' });
    k.clock.advance(30_000);
    await beat(s.token, { appVersion: '0.3.0' });
    expect((await row(s.id)).appVersion).toBe('0.3.0');
  });

  it('accepts an old player without the field; a browser never has an APK version', async () => {
    const s = await k.pairScreen();
    expect((await beat(s.token, {})).statusCode).toBe(200);
    expect(await row(s.id)).toMatchObject({ clientKind: 'android', appVersion: null });
    k.clock.advance(30_000);
    await beat(s.token, { client: 'browser', appVersion: '0.2.0' });
    expect(await row(s.id)).toMatchObject({ clientKind: 'browser', appVersion: null });
  });

  it.each(['x'.repeat(33), 'a b', '<script>', '', 7])('refuses appVersion %j', async (bad) => {
    const s = await k.pairScreen();
    expect((await beat(s.token, { appVersion: bad })).statusCode).toBe(400);
  });

  it('an unpaired screen shows no device', async () => {
    const s = await screen('x', fl.a, { clientKind: 'android', appVersion: '1', tokenHash: null });
    expect((await listed()).items.find((i) => i.id === s.id)).toMatchObject({
      client: null,
      appVersion: null,
    });
  });
});

describe('groups', () => {
  it('admin and editor create and rename; names are unique in the organization only', async () => {
    const id = await group('  Хол  ', 'editor');
    expect((await k.db.screenGroup.findUniqueOrThrow({ where: { id } })).name).toBe('Хол');
    const dup = await k.call('POST', '/api/screen-groups', 'admin', { name: 'хол' });
    expect([dup.statusCode, errCode(dup)]).toEqual([409, 'group_exists']);
    expect((await k.call('POST', '/api/screen-groups', 'other', { name: 'Хол' })).statusCode).toBe(
      201,
    );
    const renamed = await k.call('PATCH', `/api/screen-groups/${id}`, 'admin', { name: 'хол' });
    expect(renamed.statusCode).toBe(200); // its own name in another case is not a duplicate
    expect((await journal('create')).map((r) => r.entity)).toContain('screen-group');
  });

  it.each(['', '   ', 'x'.repeat(61), 'a\u0000b'])('refuses the name %j', async (name) => {
    expect((await k.call('POST', '/api/screen-groups', 'admin', { name })).statusCode).toBe(400);
  });

  it('viewer and anonymous cannot write; viewer reads', async () => {
    const id = await group('Г');
    for (const [m, url, body] of [
      ['POST', '/api/screen-groups', { name: 'x' }],
      ['PATCH', `/api/screen-groups/${id}`, { name: 'x' }],
      ['DELETE', `/api/screen-groups/${id}`, undefined],
      ['POST', '/api/screens/bulk/floor', { ids: ['a'], floorId: null }],
      ['POST', '/api/screens/bulk/group', { ids: ['a'], groupId: id }],
      ['POST', '/api/screens/bulk/unpair', { ids: ['a'] }],
    ] as const) {
      expect((await k.call(m, url, 'viewer', body)).statusCode, `${m} ${url}`).toBe(403);
      expect((await k.call(m, url, undefined, body)).statusCode, `${m} ${url}`).toBe(401);
    }
    const list = (await k.call('GET', '/api/screen-groups', 'viewer')).json();
    expect(list).toEqual({ items: [{ id, name: 'Г' }], canManage: false });
    expect((await k.call('GET', '/api/screen-groups')).statusCode).toBe(401);
  });

  it('a foreign group does not exist', async () => {
    const id = await group('Г');
    expect((await k.call('GET', '/api/screen-groups', 'other')).json()).toMatchObject({
      items: [],
    });
    for (const m of ['PATCH', 'DELETE'] as const) {
      const res = await k.call(m, `/api/screen-groups/${id}`, 'other', { name: 'y' });
      expect(res.statusCode).toBe(404);
    }
    const s = await k.db.screen.create({ data: { organizationId: k.ids.other, name: 'o' } });
    const res = await k.call('POST', '/api/screens/bulk/group', 'other', {
      ids: [s.id],
      groupId: id,
    });
    expect(res.statusCode).toBe(404);
    expect((await row(s.id)).groupId).toBeNull();
  });

  it('deleting a group keeps its screens, ungrouped', async () => {
    const id = await group('Г');
    const s = await screen('s', fl.a, { groupId: id });
    expect((await k.call('DELETE', `/api/screen-groups/${id}`, 'editor')).statusCode).toBe(204);
    expect(await row(s.id)).toMatchObject({ groupId: null, name: 's' });
    const deleted = (await journal('delete')).find((r) => r.entityId === id);
    expect(deleted).toMatchObject({ entity: 'screen-group', details: { name: 'Г' } });
  });

  it('the database itself refuses the same name in another case', async () => {
    const add = (name: string) =>
      k.db.screenGroup.create({ data: { organizationId: k.ids.org, name } });
    await add('Хол Їдальня');
    await expect(add('хол їдальня')).rejects.toThrow();
  });

  it('a limited account reads the groups but does not manage them (they are clinic-wide)', async () => {
    const id = await group('Г');
    await limitToB();
    expect((await k.call('GET', '/api/screen-groups', 'editor')).json()).toMatchObject({
      canManage: false,
    });
    for (const [m, url] of [
      ['POST', '/api/screen-groups'],
      ['PATCH', `/api/screen-groups/${id}`],
      ['DELETE', `/api/screen-groups/${id}`],
    ] as const) {
      const res = await k.call(m, url, 'editor', { name: 'x' });
      expect([res.statusCode, errCode(res)]).toEqual([403, 'branch_forbidden']);
    }
  });
});

describe('bulk actions', () => {
  it('moves, groups and unpairs, one journal row each', async () => {
    const one = await k.pairScreen('1', fl.a);
    const two = await screen('2', null);
    const ids = [one.id, two.id, two.id];
    const gid = await group('Г');

    const moved = await k.call('POST', '/api/screens/bulk/floor', 'editor', { ids, floorId: fl.b });
    expect(moved.json()).toEqual({ changed: 2 });
    expect([(await row(one.id)).floorId, (await row(two.id)).floorId]).toEqual([fl.b, fl.b]);

    await k.call('POST', '/api/screens/bulk/group', 'editor', { ids, groupId: gid });
    expect((await listed()).items.map((i) => i.groupId)).toEqual([gid, gid]);
    await k.call('POST', '/api/screens/bulk/group', 'editor', { ids: [two.id], groupId: null });
    expect((await row(two.id)).groupId).toBeNull();

    const off = await k.call('POST', '/api/screens/bulk/unpair', 'admin', { ids });
    expect(off.json()).toEqual({ changed: 2 });
    expect((await row(one.id)).tokenHash).toBeNull();
    expect((await k.player('GET', '/api/player/state', { token: one.token })).statusCode).toBe(401);

    for (const action of ['screen.bulk_move', 'screen.bulk_unpair']) {
      const rows = await journal(action);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.details).toMatchObject({ count: 2 });
    }
    expect(await journal('screen.bulk_group')).toHaveLength(2);
  });

  it('unpair is for the administrator only', async () => {
    const s = await screen('s', fl.a);
    const res = await k.call('POST', '/api/screens/bulk/unpair', 'editor', { ids: [s.id] });
    expect(res.statusCode).toBe(403);
    expect((await row(s.id)).tokenHash).not.toBeNull();
  });

  it('one foreign or unknown id: 404 and nothing changes', async () => {
    const mine = await screen('mine', fl.a);
    const foreign = await k.db.screen.create({
      data: { organizationId: k.ids.other, name: 'f', tokenHash: `f-${Math.random()}` },
    });
    const gid = await group('Г');
    for (const bad of [foreign.id, 'nope']) {
      const ids = [mine.id, bad];
      for (const [url, body] of [
        ['floor', { ids, floorId: fl.b }],
        ['group', { ids, groupId: gid }],
        ['unpair', { ids }],
      ] as const) {
        const res = await k.call('POST', `/api/screens/bulk/${url}`, 'admin', body);
        expect(res.statusCode, `${url} ${bad}`).toBe(404);
      }
    }
    expect(await row(mine.id)).toMatchObject({ floorId: fl.a, groupId: null });
    expect((await row(mine.id)).tokenHash).not.toBeNull();
    expect((await row(foreign.id)).tokenHash).not.toBeNull();
  });

  it('a limited editor: foreign branch screens and floors are out of reach', async () => {
    const own = await screen('own', fl.b);
    const other = await screen('other', fl.a);
    const everywhere = await screen('all', null);
    const gid = await group('Г');
    await limitToB();
    for (const id of [other.id, everywhere.id]) {
      for (const [url, body] of [
        ['floor', { ids: [own.id, id], floorId: fl.b }],
        ['group', { ids: [own.id, id], groupId: gid }],
      ] as const) {
        const res = await k.call('POST', `/api/screens/bulk/${url}`, 'editor', body);
        expect(res.statusCode, url).toBe(404);
      }
    }
    expect((await row(own.id)).groupId).toBeNull();
    const toForeign = await k.call('POST', '/api/screens/bulk/floor', 'editor', {
      ids: [own.id],
      floorId: fl.a,
    });
    expect(toForeign.statusCode).toBe(400);
    const toAll = await k.call('POST', '/api/screens/bulk/floor', 'editor', {
      ids: [own.id],
      floorId: null,
    });
    expect(errCode(toAll)).toBe('branch_forbidden');
    const ok = await k.call('POST', '/api/screens/bulk/group', 'editor', {
      ids: [own.id],
      groupId: gid,
    });
    expect(ok.statusCode).toBe(200);
  });

  it('a row lost between the check and the write: 404 and nothing changes', async () => {
    // The trigger drops the update of one row, as a concurrent move out of the branch would.
    const one = await screen('kept', fl.a);
    const two = await screen('skip-bulk-row', fl.a);
    const gid = await group('Г');
    await k.db.$executeRawUnsafe(
      `CREATE OR REPLACE FUNCTION skip_bulk_row() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NULL; END'`,
    );
    await k.db.$executeRawUnsafe(
      `CREATE TRIGGER skip_bulk_row BEFORE UPDATE ON "Screen" FOR EACH ROW WHEN (OLD.name = 'skip-bulk-row') EXECUTE FUNCTION skip_bulk_row()`,
    );
    try {
      const ids = [one.id, two.id];
      for (const [url, body] of [
        ['floor', { ids, floorId: fl.b }],
        ['group', { ids, groupId: gid }],
        ['unpair', { ids }],
      ] as const) {
        const res = await k.call('POST', `/api/screens/bulk/${url}`, 'admin', body);
        expect(res.statusCode, url).toBe(404);
      }
    } finally {
      await k.db.$executeRawUnsafe(`DROP TRIGGER skip_bulk_row ON "Screen"`);
      await k.db.$executeRawUnsafe(`DROP FUNCTION skip_bulk_row()`);
    }
    expect(await row(one.id)).toMatchObject({ floorId: fl.a, groupId: null });
    expect((await row(one.id)).tokenHash).not.toBeNull();
  });

  it('a move that changes nothing is not journalled', async () => {
    const s = await screen('s', fl.a);
    const res = await k.call('POST', '/api/screens/bulk/floor', 'editor', {
      ids: [s.id],
      floorId: fl.a,
    });
    expect(res.json()).toEqual({ changed: 0 });
    expect(await journal('screen.bulk_move')).toHaveLength(0);
  });

  it.each([
    { ids: [] },
    { ids: Array.from({ length: 201 }, (_, i) => `s${i}`) },
    { ids: ['a'], extra: 1 },
    {},
  ])('refuses the body %#', async (body) => {
    expect((await k.call('POST', '/api/screens/bulk/unpair', 'admin', body)).statusCode).toBe(400);
  });
});
