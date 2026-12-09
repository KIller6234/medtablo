// Unpair (P1.17): the token is reset, the Screen row (name, floor, history) stays.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { hashPassword } from '../auth/passwords.js';
import { errCode, makeKit, type Kit } from './test-kit.js';

let k: Kit;
beforeAll(async () => {
  k = await makeKit({ prefix: 'scr-un' });
  // The kit has no owner: one per organization (partial unique index), made here.
  await k.db.user.create({
    data: {
      organizationId: k.ids.org,
      login: 'scr-un-owner',
      passwordHash: await hashPassword('correct horse battery staple'),
      role: 'owner',
    },
  });
  await k.login('owner');
}, 600_000);
beforeEach(() => k.reset());
afterAll(() => k.close());

interface Item {
  id: string;
  name: string;
  floorId: string | null;
  status: string;
  paired: boolean;
  mode: string | null;
}
const list = async (who = 'admin') =>
  (await k.call('GET', '/api/screens', who)).json() as { items: Item[] };
const hb = (token: string) =>
  k.player('POST', '/api/player/heartbeat', {
    token,
    payload: { v: '1.0.0', mode: 'schedule', client: 'browser' },
  });
const unpair = (id: string, who = 'admin') => k.call('POST', `/api/screens/${id}/unpair`, who);

describe('POST /api/screens/:id/unpair', () => {
  it('resets the token, keeps the row: name, floor, createdAt; the token stops working', async () => {
    const floor = await k.floor(2);
    const s = await k.pairScreen('Хол', floor);
    expect((await hb(s.token)).statusCode).toBe(200);
    const before = await k.db.screen.findUniqueOrThrow({ where: { id: s.id } });

    const res = await unpair(s.id);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      id: s.id,
      name: 'Хол',
      floorId: floor,
      paired: false,
      status: 'offline',
      mode: null,
    });
    expect(JSON.stringify(res.json())).not.toMatch(/token/i);

    const row = await k.db.screen.findUniqueOrThrow({ where: { id: s.id } });
    expect(row.tokenHash).toBeNull();
    expect(row.pairCode).toBeNull();
    expect(row.name).toBe('Хол');
    expect(row.floorId).toBe(floor);
    expect(row.createdAt).toEqual(before.createdAt);

    const after = await hb(s.token);
    expect(after.statusCode).toBe(401);
    expect(errCode(after)).toBe('invalid_screen_token');
    const st = await k.player('GET', '/api/player/pair/status', { token: s.token });
    expect(st.json()).toEqual({ status: 'unknown' });
  });

  it('the list shows it as not paired and offline; a paired one is paired', async () => {
    const a = await k.pairScreen('А');
    await k.pairScreen('Б');
    await hb(a.token);
    await unpair(a.id);
    const items = (await list()).items;
    expect(items.find((i) => i.name === 'А')).toMatchObject({ paired: false, status: 'offline' });
    expect(items.find((i) => i.name === 'Б')).toMatchObject({ paired: true });
  });

  it('a second unpair of the same screen is an idempotent 200 with one audit row', async () => {
    const s = await k.pairScreen();
    expect((await unpair(s.id)).statusCode).toBe(200);
    expect((await unpair(s.id)).statusCode).toBe(200);
    await new Promise((r) => setTimeout(r, 80));
    expect(
      await k.db.auditLog.count({
        where: { organizationId: k.ids.org, entity: 'screen', action: 'unpair', entityId: s.id },
      }),
    ).toBe(1);
  });

  it('is journaled as screen.unpair without any token data', async () => {
    const s = await k.pairScreen('Журнал');
    await unpair(s.id);
    await new Promise((r) => setTimeout(r, 80));
    const rows = await k.db.auditLog.findMany({
      where: { organizationId: k.ids.org, entity: 'screen', action: 'unpair' },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.entityId).toBe(s.id);
    expect(JSON.stringify(rows[0]!.details ?? {})).not.toMatch(/st_|token|hash/i);
  });

  it('roles: anonymous 401, viewer and editor 403, admin and owner 200', async () => {
    const s = await k.pairScreen();
    expect((await k.call('POST', `/api/screens/${s.id}/unpair`)).statusCode).toBe(401);
    expect((await unpair(s.id, 'viewer')).statusCode).toBe(403);
    expect((await unpair(s.id, 'editor')).statusCode).toBe(403);
    expect((await hb(s.token)).statusCode).toBe(200); // nothing happened
    expect((await unpair(s.id, 'admin')).statusCode).toBe(200);
    const o = await k.pairScreen('Другий');
    expect((await unpair(o.id, 'owner')).statusCode).toBe(200);
  });

  it('another organization: 404 and the screen is untouched; unknown id 404', async () => {
    const s = await k.pairScreen('Свій');
    expect((await unpair(s.id, 'other')).statusCode).toBe(404);
    expect((await unpair('nope')).statusCode).toBe(404);
    expect((await hb(s.token)).statusCode).toBe(200);
    expect((await list()).items[0]).toMatchObject({ paired: true });
  });

  it('after unpair a new code can be paired as a NEW screen; the old row stays', async () => {
    const s = await k.pairScreen('Стара');
    await unpair(s.id);
    const fresh = await k.pairScreen('Нова');
    expect(fresh.id).not.toBe(s.id);
    expect((await hb(fresh.token)).statusCode).toBe(200);
    expect((await hb(s.token)).statusCode).toBe(401);
    expect((await list()).items.map((i) => i.name)).toEqual(['Нова', 'Стара']);
  });

  it('PATCH and DELETE still work on an unpaired screen', async () => {
    const s = await k.pairScreen('Назва');
    await unpair(s.id);
    const p = await k.call('PATCH', `/api/screens/${s.id}`, 'admin', { name: 'Інша' });
    expect(p.json()).toMatchObject({ name: 'Інша', paired: false });
    expect((await k.call('DELETE', `/api/screens/${s.id}`, 'admin')).statusCode).toBe(204);
  });
});

describe('parallel and limits', () => {
  it('two parallel unpairs: both 200, exactly one journal row', async () => {
    const s = await k.pairScreen('Паралельний');
    const rs = await Promise.all([unpair(s.id), unpair(s.id)]);
    expect(rs.map((r) => r.statusCode)).toEqual([200, 200]);
    await new Promise((r) => setTimeout(r, 80));
    expect(
      await k.db.auditLog.count({
        where: { organizationId: k.ids.org, entity: 'screen', action: 'unpair', entityId: s.id },
      }),
    ).toBe(1);
    expect((await hb(s.token)).statusCode).toBe(401);
  });

  it('an unpaired screen does not use the screen limit of the organization', async () => {
    await k.db.organization.update({ where: { id: k.ids.org }, data: { maxScreens: 1 } });
    try {
      const first = await k.pairScreen('Перший');
      const { code } = await k.request();
      const full = await k.call('POST', '/api/screens/pair', 'admin', {
        code,
        name: 'Другий',
        floorId: null,
      });
      expect(full.statusCode).toBeGreaterThanOrEqual(400); // limit reached with one paired screen
      await unpair(first.id);
      const again = await k.call('POST', '/api/screens/pair', 'admin', {
        code,
        name: 'Другий',
        floorId: null,
      });
      expect(again.statusCode).toBe(201);
      const { code: third } = await k.request();
      const over = await k.call('POST', '/api/screens/pair', 'admin', {
        code: third,
        name: 'Третій',
        floorId: null,
      });
      expect(over.statusCode).toBeGreaterThanOrEqual(400);
      expect((await list()).items).toHaveLength(2); // the unpaired row stays
    } finally {
      await k.db.organization.update({ where: { id: k.ids.org }, data: { maxScreens: null } });
    }
  });
});
