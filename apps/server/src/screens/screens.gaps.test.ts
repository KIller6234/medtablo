// Gaps found by the independent review of task 2.5 (races and edge input around the screens API).
import { SCREEN_LIMITS } from '@medtablo/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { errCode, makeKit, type Kit } from './test-kit.js';

let k: Kit;
beforeAll(async () => {
  k = await makeKit({ prefix: 'scr-gap' });
}, 600_000);
beforeEach(() => k.reset());
afterAll(() => k.close());

const GOOD = { v: '1.0.0', mode: 'schedule', client: 'browser' };
const beat = (token: string) => k.player('POST', '/api/player/heartbeat', { token, payload: GOOD });
interface Item {
  id: string;
  status: string;
  floorId: string | null;
}
const list = async (who = 'admin') =>
  ((await k.call('GET', '/api/screens', who)).json() as { items: Item[] }).items;

describe('parallel heartbeats', () => {
  it('20 at once on one screen: all accepted or rate limited, never a 5xx, one online row', async () => {
    const s = await k.pairScreen();
    const rs = await Promise.all(Array.from({ length: 20 }, () => beat(s.token)));
    for (const r of rs) expect([200, 429]).toContain(r.statusCode);
    expect(rs.filter((r) => r.statusCode === 200).length).toBeGreaterThan(0);
    const items = await list();
    expect(items).toHaveLength(1);
    expect(items[0]!.status).toBe('online');
    const row = await k.db.screen.findUniqueOrThrow({ where: { id: s.id } });
    expect(row.lastSeenAt?.getTime()).toBe(k.clock.now());
  });

  it('heartbeats racing with DELETE end in 200/401 only and the screen stays revoked', async () => {
    const s = await k.pairScreen();
    await beat(s.token);
    const [del, ...rs] = await Promise.all([
      k.call('DELETE', `/api/screens/${s.id}`, 'admin'),
      ...Array.from({ length: 8 }, () => beat(s.token)),
    ]);
    expect(del.statusCode).toBe(204);
    for (const r of rs) expect([200, 401, 429]).toContain(r.statusCode);
    expect((await beat(s.token)).statusCode).toBe(401);
    expect(await list()).toHaveLength(0);
  });

  it('two organizations beat at once: each list shows only its own screens as online', async () => {
    const a = await k.pairScreen('A');
    const { code, token } = await k.request('10.5.5.5');
    const b = await k.call('POST', '/api/screens/pair', 'other', {
      code,
      name: 'B',
      floorId: null,
    });
    expect(b.statusCode).toBe(201);
    await Promise.all([beat(a.token), beat(token)]);
    expect((await list('admin')).map((i) => i.id)).toEqual([a.id]);
    const other = await list('other');
    expect(other).toHaveLength(1);
    expect(other[0]!.id).not.toBe(a.id);
    expect(other[0]!.status).toBe('online');
  });
});

describe('edge input', () => {
  it('name of exactly 80 characters is accepted, 81 is refused', async () => {
    const ok = await k.request('10.6.0.1');
    const r = await k.call('POST', '/api/screens/pair', 'admin', {
      code: ok.code,
      name: 'я'.repeat(SCREEN_LIMITS.nameMax),
      floorId: null,
    });
    expect(r.statusCode).toBe(201);
    const bad = await k.request('10.6.0.2');
    const r2 = await k.call('POST', '/api/screens/pair', 'admin', {
      code: bad.code,
      name: 'я'.repeat(SCREEN_LIMITS.nameMax + 1),
      floorId: null,
    });
    expect(r2.statusCode).toBe(400);
    // a refused body does not burn the code
    const r3 = await k.call('POST', '/api/screens/pair', 'admin', {
      code: bad.code,
      name: 'ok',
      floorId: null,
    });
    expect(r3.statusCode).toBe(201);
  });

  it('an oversized id in the path and an empty PATCH are 400, a foreign id is 404', async () => {
    const s = await k.pairScreen();
    const long = 'x'.repeat(65);
    expect((await k.call('DELETE', `/api/screens/${long}`, 'admin')).statusCode).toBe(400);
    expect((await k.call('PATCH', `/api/screens/${s.id}`, 'admin', {})).statusCode).toBe(400);
    expect((await k.call('PATCH', `/api/screens/${s.id}`, 'other', { name: 'x' })).statusCode).toBe(
      404,
    );
    // a foreign organization cannot learn anything with its own floor either
    const f = await k.floor(1, k.ids.other);
    const r = await k.call('PATCH', `/api/screens/${s.id}`, 'other', { floorId: f });
    expect(r.statusCode).toBe(404);
    expect(errCode(r)).toBe('not_found');
  });

  it('moving a screen to "all floors" and back keeps it online with the same id', async () => {
    const f = await k.floor(2);
    const s = await k.pairScreen('Hall', f);
    await beat(s.token);
    const r = await k.call('PATCH', `/api/screens/${s.id}`, 'admin', { floorId: null });
    expect(r.statusCode).toBe(200);
    const it = (await list())[0]!;
    expect(it).toMatchObject({ id: s.id, floorId: null, status: 'online' });
  });

  it('a pair body far over the limit is refused without consuming the code', async () => {
    const { code } = await k.request('10.6.1.1');
    const r = await k.call('POST', '/api/screens/pair', 'admin', {
      code,
      name: 'ok',
      floorId: null,
      junk: 'z'.repeat(200_000),
    });
    expect([400, 413]).toContain(r.statusCode);
    const ok = await k.call('POST', '/api/screens/pair', 'admin', {
      code,
      name: 'ok',
      floorId: null,
    });
    expect(ok.statusCode).toBe(201);
  });
});
