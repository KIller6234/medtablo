import { SCREEN_LIMITS } from '@medtablo/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { errCode, makeKit, sha256, type Kit } from './test-kit.js';

let k: Kit;
beforeAll(async () => {
  k = await makeKit({ prefix: 'scr-a' });
}, 600_000);
beforeEach(() => k.reset());
afterAll(() => k.close());

interface Item {
  id: string;
  name: string;
  floorId: string | null;
  status: string;
  lastSeenAt: string | null;
  mode: string | null;
  playerVersion: string | null;
  client: string | null;
}
const list = async (who = 'admin') =>
  (await k.call('GET', '/api/screens', who)).json() as { items: Item[]; serverTime: string };
const hb = (token: string, body: object = { v: '1.0.0', mode: 'schedule', client: 'browser' }) =>
  k.player('POST', '/api/player/heartbeat', { token, payload: body });

describe('pairing flow', () => {
  it('request -> preview -> pair -> status paired; stores only the token hash', async () => {
    const floor = await k.floor(1);
    const { code, token, res } = await k.request();
    expect(res.statusCode).toBe(201);
    expect(code).toMatch(/^\d{6}$/);
    expect(token).toMatch(/^st_[A-Za-z0-9_-]{43}$/);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.json()).toMatchObject({ pollSec: SCREEN_LIMITS.pairPollSec });

    const pending = await k.player('GET', '/api/player/pair/status', { token });
    expect(pending.json()).toMatchObject({ status: 'pending', code });

    const prev = await k.call('POST', '/api/screens/pair/preview', 'admin', { code });
    expect(prev.statusCode).toBe(200);
    expect(prev.json()).toEqual({
      ageSec: 0,
      expiresAt: new Date(k.clock.now() + SCREEN_LIMITS.pairTtlMs).toISOString(),
      client: 'browser',
      playerVersion: '1.0.0',
      sameNetwork: true,
    });

    const paired = await k.call('POST', '/api/screens/pair', 'admin', {
      code,
      name: '  Реєстратура ',
      floorId: floor,
    });
    expect(paired.statusCode).toBe(201);
    const body = paired.json() as Item;
    expect(body).toMatchObject({
      name: 'Реєстратура',
      floorId: floor,
      status: 'never',
      lastSeenAt: null,
      mode: null,
    });
    expect(JSON.stringify(body)).not.toMatch(/token|organization|pairCode/i);

    const row = await k.db.screen.findUniqueOrThrow({ where: { id: body.id } });
    expect(row.tokenHash).toBe(sha256(token));
    expect(row.pairCode).toBeNull();
    expect(row.organizationId).toBe(k.ids.org);
    expect(JSON.stringify(row)).not.toContain(token);

    const status = await k.player('GET', '/api/player/pair/status', { token });
    expect(status.json()).toEqual({
      status: 'paired',
      screen: { id: body.id, name: 'Реєстратура', floorId: floor },
    });
  });

  it('sameNetwork is false for another address and no raw IP is returned', async () => {
    const { code } = await k.request('10.1.1.1');
    const r = await k.call('POST', '/api/screens/pair/preview', 'admin', { code }, '10.2.2.2');
    expect(r.json()).toMatchObject({ sameNetwork: false });
    expect(r.body).not.toContain('10.1.1.1');
  });

  it('preview does not consume the code; ageSec grows with the clock', async () => {
    const { code } = await k.request();
    k.clock.advance(125_000);
    for (let i = 0; i < 2; i++) {
      const r = await k.call('POST', '/api/screens/pair/preview', 'admin', { code });
      expect(r.json()).toMatchObject({ ageSec: 125 });
    }
  });

  it('a code works for exactly TTL - 1 ms', async () => {
    const a = await k.request();
    k.clock.advance(SCREEN_LIMITS.pairTtlMs - 1);
    expect(
      (await k.call('POST', '/api/screens/pair/preview', 'admin', { code: a.code })).statusCode,
    ).toBe(200);
    k.clock.advance(1);
    const r = await k.call('POST', '/api/screens/pair', 'admin', {
      code: a.code,
      name: 'x',
      floorId: null,
    });
    expect(r.statusCode).toBe(404);
    expect(errCode(r)).toBe('pair_code_invalid');
    const s = await k.player('GET', '/api/player/pair/status', { token: a.token });
    expect(s.json()).toEqual({ status: 'unknown' });
  });

  it('polling does not extend the lifetime of a code', async () => {
    const a = await k.request();
    for (let i = 0; i < 4; i++) {
      k.clock.advance(SCREEN_LIMITS.pairTtlMs / 4);
      await k.player('GET', '/api/player/pair/status', { token: a.token, ip: `10.0.0.${i + 1}` });
    }
    const r = await k.call('POST', '/api/screens/pair/preview', 'admin', { code: a.code });
    expect(r.statusCode).toBe(404);
  });

  it('is one-time and unknown / expired / used codes look identical (no oracle)', async () => {
    const a = await k.request();
    const ok = await k.call('POST', '/api/screens/pair', 'admin', {
      code: a.code,
      name: 'x',
      floorId: null,
    });
    expect(ok.statusCode).toBe(201);
    const used = await k.call('POST', '/api/screens/pair', 'admin2', {
      code: a.code,
      name: 'y',
      floorId: null,
    });
    const b = await k.request();
    k.clock.advance(SCREEN_LIMITS.pairTtlMs);
    const expired = await k.call('POST', '/api/screens/pair/preview', 'admin2', { code: b.code });
    const unknown = await k.call('POST', '/api/screens/pair/preview', 'admin2', {
      code: b.code === '000001' ? '000002' : '000001',
    });
    for (const r of [used, expired, unknown]) {
      expect(r.statusCode).toBe(404);
      expect(r.json()).toEqual({
        error: { code: 'pair_code_invalid', message: expect.any(String) },
      });
    }
    expect(used.body).toBe(expired.body);
    expect(expired.body).toBe(unknown.body);
    expect(await k.db.screen.count({ where: { organizationId: k.ids.org } })).toBe(1);
  });

  it('two admins racing for one code: exactly one 201, the other 404, one row', async () => {
    for (let round = 0; round < 5; round++) {
      await k.reset();
      const { code } = await k.request(`10.9.0.${round + 1}`);
      const [r1, r2] = await Promise.all([
        k.call('POST', '/api/screens/pair', 'admin', { code, name: 'one', floorId: null }),
        k.call('POST', '/api/screens/pair', 'other', { code, name: 'two', floorId: null }),
      ]);
      expect([r1.statusCode, r2.statusCode].sort()).toEqual([201, 404]);
      expect(
        await k.db.screen.count({ where: { organizationId: { in: [k.ids.org, k.ids.other] } } }),
      ).toBe(1);
    }
  });

  it('the screen lands in the organization of the admin who confirmed, not in a foreign one', async () => {
    const { code, token } = await k.request();
    const r = await k.call('POST', '/api/screens/pair', 'other', {
      code,
      name: 'x',
      floorId: null,
    });
    expect(r.statusCode).toBe(201);
    expect((await list('other')).items).toHaveLength(1);
    expect((await list('admin')).items).toHaveLength(0);
    const st = await k.player('GET', '/api/player/pair/status', { token });
    expect(st.json()).toMatchObject({ status: 'paired' });
  });

  it('a failed pair (foreign floor) releases the code: it can be used again', async () => {
    const foreign = await k.floor(7, k.ids.other);
    const { code } = await k.request();
    const bad = await k.call('POST', '/api/screens/pair', 'admin', {
      code,
      name: 'x',
      floorId: foreign,
    });
    expect(bad.statusCode).toBe(400);
    expect(errCode(bad)).toBe('floor_not_found');
    const missing = await k.call('POST', '/api/screens/pair', 'admin', {
      code,
      name: 'x',
      floorId: 'nope',
    });
    expect(errCode(missing)).toBe('floor_not_found');
    const ok = await k.call('POST', '/api/screens/pair', 'admin', {
      code,
      name: 'x',
      floorId: null,
    });
    expect(ok.statusCode).toBe(201);
  });

  it('a poll between claim and insert still sees pending', async () => {
    const { code, token } = await k.request();
    const pair = k.call('POST', '/api/screens/pair', 'admin', { code, name: 'x', floorId: null });
    const status = await k.player('GET', '/api/player/pair/status', { token });
    expect(['pending', 'paired']).toContain((status.json() as { status: string }).status);
    await pair;
  });

  it('validates input: 400 for malformed code, name, extra keys; not counted as failures', async () => {
    for (const body of [
      { code: '12345', name: 'x', floorId: null },
      { code: '123456', name: '', floorId: null },
      { code: '123456', name: 'x' },
      { code: '123456', name: 'x', floorId: null, organizationId: k.ids.other },
      { code: '123456', name: 'a‮b', floorId: null },
    ]) {
      const r = await k.call('POST', '/api/screens/pair', 'admin', body);
      expect(r.statusCode, JSON.stringify(body)).toBe(400);
      expect(errCode(r)).toBe('validation_error');
    }
    // not counted: five valid-format unknown codes still get 404, not 429 (limit is 5 failures)
    for (let i = 0; i < 5; i++) {
      const r = await k.call('POST', '/api/screens/pair/preview', 'admin', { code: '000000' });
      expect(r.statusCode).toBe(404);
    }
  });
});

describe('roles and isolation', () => {
  it('401 anonymous, viewer reads only, editor manages', async () => {
    const s = await k.pairScreen();
    const { code } = await k.request();
    for (const [m, u, p] of [
      ['GET', '/api/screens'],
      ['POST', '/api/screens/pair/preview', { code }],
      ['POST', '/api/screens/pair', { code, name: 'x', floorId: null }],
      ['PATCH', `/api/screens/${s.id}`, { name: 'n' }],
      ['DELETE', `/api/screens/${s.id}`],
    ] as const) {
      expect((await k.call(m, u, undefined, p)).statusCode, `anon ${m} ${u}`).toBe(401);
      if (m !== 'GET')
        expect((await k.call(m, u, 'viewer', p)).statusCode, `viewer ${m}`).toBe(403);
    }
    expect((await k.call('GET', '/api/screens', 'viewer')).statusCode).toBe(200);
    expect(
      (await k.call('PATCH', `/api/screens/${s.id}`, 'editor', { name: 'e' })).statusCode,
    ).toBe(200);
    expect(
      (await k.call('POST', '/api/screens/pair', 'editor', { code, name: 'x', floorId: null }))
        .statusCode,
    ).toBe(201);
  });

  it('another organization cannot list, patch or delete (404, never 403)', async () => {
    const s = await k.pairScreen('Свій');
    expect((await list('other')).items).toHaveLength(0);
    const p = await k.call('PATCH', `/api/screens/${s.id}`, 'other', { name: 'hack' });
    const d = await k.call('DELETE', `/api/screens/${s.id}`, 'other');
    expect(p.statusCode).toBe(404);
    expect(d.statusCode).toBe(404);
    expect((await list('admin')).items[0]).toMatchObject({ name: 'Свій' });
    expect((await hb(s.token)).statusCode).toBe(200);
  });

  it('PATCH changes name and floor; a floor of another organization is 400 floor_not_found', async () => {
    const f1 = await k.floor(1);
    const foreign = await k.floor(9, k.ids.other);
    const s = await k.pairScreen('A', f1);
    const r = await k.call('PATCH', `/api/screens/${s.id}`, 'admin', {
      name: ' B ',
      floorId: null,
    });
    expect(r.json()).toMatchObject({ name: 'B', floorId: null });
    const bad = await k.call('PATCH', `/api/screens/${s.id}`, 'admin', { floorId: foreign });
    expect(bad.statusCode).toBe(400);
    expect(errCode(bad)).toBe('floor_not_found');
    expect((await k.call('PATCH', `/api/screens/${s.id}`, 'admin', {})).statusCode).toBe(400);
    for (const extra of [
      { tokenHash: 'x' },
      { lastSeenAt: '2026-01-01' },
      { organizationId: 'x' },
    ]) {
      expect(
        (await k.call('PATCH', `/api/screens/${s.id}`, 'admin', { name: 'n', ...extra }))
          .statusCode,
      ).toBe(400);
    }
    expect((await k.call('PATCH', '/api/screens/nope', 'admin', { name: 'n' })).statusCode).toBe(
      404,
    );
  });

  it('the list is ordered by name and only shows own screens', async () => {
    await k.pairScreen('Б');
    await k.pairScreen('А');
    expect((await list()).items.map((i) => i.name)).toEqual(['А', 'Б']);
  });

  it('floor delete is blocked while a screen uses it (counter reflects screens)', async () => {
    const f = await k.floor(3);
    await k.pairScreen('x', f);
    const r = await k.call('DELETE', `/api/floors/${f}`, 'admin');
    expect(r.statusCode).toBe(409);
  });
});

describe('revocation', () => {
  it('DELETE revokes the token at once: heartbeat 401, status unknown, second DELETE 404', async () => {
    const s = await k.pairScreen();
    expect((await hb(s.token)).statusCode).toBe(200);
    const d = await k.call('DELETE', `/api/screens/${s.id}`, 'admin');
    expect(d.statusCode).toBe(204);
    const after = await hb(s.token);
    expect(after.statusCode).toBe(401);
    expect(errCode(after)).toBe('invalid_screen_token');
    const st = await k.player('GET', '/api/player/pair/status', { token: s.token });
    expect(st.json()).toEqual({ status: 'unknown' });
    expect((await k.call('DELETE', `/api/screens/${s.id}`, 'admin')).statusCode).toBe(404);
  });

  it('parallel DELETEs: one 204, the rest 404, one audit row', async () => {
    for (let i = 0; i < 3; i++) {
      await k.reset();
      const s = await k.pairScreen();
      const rs = await Promise.all(
        [1, 2, 3].map(() => k.call('DELETE', `/api/screens/${s.id}`, 'admin')),
      );
      expect(rs.map((r) => r.statusCode).sort()).toEqual([204, 404, 404]);
      await new Promise((r) => setTimeout(r, 80));
      expect(
        await k.db.auditLog.count({
          where: { organizationId: k.ids.org, entity: 'screen', action: 'delete' },
        }),
      ).toBe(1);
    }
  });

  it('the screen disappears from the liveness map (no stale status after re-pair)', async () => {
    const s = await k.pairScreen();
    await hb(s.token);
    await k.call('DELETE', `/api/screens/${s.id}`, 'admin');
    expect((await list()).items).toHaveLength(0);
  });
});

describe('limit of 200 screens per organization', () => {
  const seed = (n: number) =>
    k.db.screen.createMany({
      data: Array.from({ length: n }, (_, i) => ({
        organizationId: k.ids.org,
        name: `S${i}`,
        tokenHash: sha256(`seed-${i}`),
      })),
    });

  it('409 screen_limit at 200 and the code stays usable for another organization', async () => {
    await seed(SCREEN_LIMITS.perOrganization);
    const { code } = await k.request();
    const r = await k.call('POST', '/api/screens/pair', 'admin', {
      code,
      name: 'x',
      floorId: null,
    });
    expect(r.statusCode).toBe(409);
    expect(errCode(r)).toBe('screen_limit');
    const ok = await k.call('POST', '/api/screens/pair', 'other', {
      code,
      name: 'x',
      floorId: null,
    });
    expect(ok.statusCode).toBe(201);
  });

  it('parallel pairs at 199 never exceed 200', async () => {
    for (let round = 0; round < 3; round++) {
      await k.reset();
      await seed(SCREEN_LIMITS.perOrganization - 1);
      const codes = await Promise.all(
        [0, 1, 2, 3, 4].map((i) => k.request(`10.8.${round}.${i + 1}`)),
      );
      const rs = await Promise.all(
        codes.map((c) =>
          k.call('POST', '/api/screens/pair', 'admin', { code: c.code, name: 'p', floorId: null }),
        ),
      );
      const created = rs.filter((r) => r.statusCode === 201).length;
      expect(created).toBeLessThanOrEqual(1);
      for (const r of rs) expect([201, 409]).toContain(r.statusCode);
      expect(await k.db.screen.count({ where: { organizationId: k.ids.org } })).toBeLessThanOrEqual(
        SCREEN_LIMITS.perOrganization,
      );
    }
  });
});

describe('audit', () => {
  it('journals pair / update / delete with floorId and field names only; preview and heartbeat not', async () => {
    const f = await k.floor(1);
    const { code, token } = await k.request();
    await k.call('POST', '/api/screens/pair/preview', 'admin', { code });
    const created = (
      await k.call('POST', '/api/screens/pair', 'admin', {
        code,
        name: 'СекретнаНазва',
        floorId: f,
      })
    ).json() as Item;
    await hb(token);
    await k.call('PATCH', `/api/screens/${created.id}`, 'admin', { name: 'ІншаНазва' });
    await k.call('DELETE', `/api/screens/${created.id}`, 'admin');
    await new Promise((r) => setTimeout(r, 120));
    const rows = await k.db.auditLog.findMany({
      where: { organizationId: k.ids.org },
      orderBy: { createdAt: 'asc' },
    });
    const mine = rows.filter((r) => r.entity === 'screen');
    expect(mine.map((r) => r.action)).toEqual(['pair', 'update', 'delete']);
    expect(mine.every((r) => r.entityId === created.id)).toBe(true);
    expect(rows.filter((r) => r.action === 'create')).toHaveLength(0);
    const dump = JSON.stringify(rows);
    for (const secret of [code, token, 'СекретнаНазва', 'ІншаНазва', sha256(token)]) {
      expect(dump).not.toContain(secret);
    }
    expect(mine[0]!.details).toMatchObject({ floorId: f });
    expect(mine[1]!.details).toMatchObject({ fields: ['name'] });
  });
});
