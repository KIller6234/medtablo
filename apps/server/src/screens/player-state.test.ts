import { playerStateSchema } from '@medtablo/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { errCode, makeKit, type Kit } from './test-kit.js';

let k: Kit;
beforeAll(async () => {
  k = await makeKit({ prefix: 'scr-state' });
}, 600_000);
beforeEach(async () => {
  await k.db.doctor.deleteMany({ where: { organizationId: { in: [k.ids.org, k.ids.other] } } });
  await k.reset();
});
afterAll(async () => {
  await k.db.doctor.deleteMany({ where: { organizationId: { in: [k.ids.org, k.ids.other] } } });
  await k.close();
});

const state = (token?: string) => k.player('GET', '/api/player/state', token ? { token } : {});
const hours = ['08:00–14:00', '', '', '', ''];
async function doctor(floorId: string, name: string, organizationId = k.ids.org, sortOrder = 0) {
  await k.db.doctor.create({
    data: { organizationId, floorId, spec: 'Терапевт', name, cabinet: '101', hours, sortOrder },
  });
}

describe('GET /api/player/state', () => {
  it('needs a screen token (none, garbage, session cookie)', async () => {
    expect((await state()).statusCode).toBe(401);
    const bad = await state(`st_${'a'.repeat(43)}`);
    expect(bad.statusCode).toBe(401);
    expect(errCode(bad)).toBe('invalid_screen_token');
    const cookie = await k.login('admin');
    const viaCookie = await k.app.inject({
      method: 'GET',
      url: '/api/player/state',
      headers: { cookie },
    });
    expect(viaCookie.statusCode).toBe(401);
  });

  it('returns only the doctors of the screen floor, with an allow-listed shape', async () => {
    const f1 = await k.floor(1);
    const f2 = await k.floor(2);
    await doctor(f1, 'Перший', k.ids.org, 1);
    await doctor(f1, 'Другий', k.ids.org, 0);
    await doctor(f2, 'Інший поверх');
    const s = await k.pairScreen('Тест', f1);
    const r = await state(s.token);
    expect(r.statusCode).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    const body = playerStateSchema.parse(r.json());
    expect(body.floor).toEqual({ number: 1, name: '' });
    expect(body.doctors.map((d) => d.name)).toEqual(['Другий', 'Перший']);
    expect(body.doctors[0]!.floorNumber).toBe(1);
    expect(body.organization.name).toBe('scr-state clinic');
    const text = r.body;
    expect(text).not.toContain(k.ids.org);
    expect(text).not.toContain(f1);
    expect(text).not.toContain(f2);
    expect(text).not.toContain('Інший поверх');
    expect(text).not.toMatch(/organizationId|tokenHash|translations/);
  });

  it('a screen without a floor gets all floors, ordered by floor then order', async () => {
    const f1 = await k.floor(1);
    const f2 = await k.floor(2);
    await doctor(f2, 'B2', k.ids.org, 0);
    await doctor(f1, 'A1', k.ids.org, 5);
    const s = await k.pairScreen('Усі', null);
    const body = playerStateSchema.parse((await state(s.token)).json());
    expect(body.floor).toBeNull();
    expect(body.doctors.map((d) => [d.floorNumber, d.name])).toEqual([
      [1, 'A1'],
      [2, 'B2'],
    ]);
  });

  it('never shows another organization', async () => {
    const f1 = await k.floor(1);
    const foreign = await k.floor(1, k.ids.other);
    await doctor(foreign, 'Чужий', k.ids.other);
    await doctor(f1, 'Свій');
    const s = await k.pairScreen('Усі', null);
    const body = playerStateSchema.parse((await state(s.token)).json());
    expect(body.doctors.map((d) => d.name)).toEqual(['Свій']);
  });

  it('follows a floor change made in the admin at the next call', async () => {
    const f1 = await k.floor(1);
    const f2 = await k.floor(2);
    await doctor(f1, 'Одиниця');
    await doctor(f2, 'Двійка');
    const s = await k.pairScreen('Тест', f1);
    expect(playerStateSchema.parse((await state(s.token)).json()).doctors[0]!.name).toBe('Одиниця');
    expect(
      (await k.call('PATCH', `/api/screens/${s.id}`, 'admin', { floorId: f2 })).statusCode,
    ).toBe(200);
    expect(playerStateSchema.parse((await state(s.token)).json()).doctors[0]!.name).toBe('Двійка');
  });

  it('a floor screen ignores a same-numbered floor and its doctors in another organization', async () => {
    const mine = await k.floor(1);
    const foreign = await k.floor(1, k.ids.other);
    await doctor(mine, 'Свій');
    await doctor(foreign, 'Чужий', k.ids.other);
    const s = await k.pairScreen('Поверх 1', mine);
    const r = await state(s.token);
    expect(playerStateSchema.parse(r.json()).doctors.map((d) => d.name)).toEqual(['Свій']);
    expect(r.body).not.toContain('Чужий');
  });

  it('orders an all-floors screen by floor NUMBER (not creation order or text), then sortOrder', async () => {
    const f10 = await k.floor(10);
    const f2 = await k.floor(2);
    const f1 = await k.floor(1);
    await doctor(f10, 'D10', k.ids.org, 0);
    await doctor(f2, 'D2b', k.ids.org, 1);
    await doctor(f1, 'D1', k.ids.org, 0);
    await doctor(f2, 'D2a', k.ids.org, 0);
    const s = await k.pairScreen('Усі', null);
    const body = playerStateSchema.parse((await state(s.token)).json());
    expect(body.doctors.map((d) => d.name)).toEqual(['D1', 'D2a', 'D2b', 'D10']);
  });

  it('switches mode both ways at the next call: floor -> all floors -> another floor', async () => {
    const f1 = await k.floor(1);
    const f2 = await k.floor(2);
    await doctor(f1, 'Одиниця');
    await doctor(f2, 'Двійка');
    const s = await k.pairScreen('Тест', f1);
    const names = async () => {
      const b = playerStateSchema.parse((await state(s.token)).json());
      return { floor: b.floor?.number ?? null, names: b.doctors.map((d) => d.name) };
    };
    expect(await names()).toEqual({ floor: 1, names: ['Одиниця'] });
    await k.call('PATCH', `/api/screens/${s.id}`, 'admin', { floorId: null });
    expect(await names()).toEqual({ floor: null, names: ['Одиниця', 'Двійка'] });
    await k.call('PATCH', `/api/screens/${s.id}`, 'admin', { floorId: f2 });
    expect(await names()).toEqual({ floor: 2, names: ['Двійка'] });
  });

  it('a floor with a bound screen cannot be deleted, and the screen keeps working', async () => {
    const f1 = await k.floor(1);
    await doctor(f1, 'Одиниця');
    const s = await k.pairScreen('Тест', f1);
    const del = await k.call('DELETE', `/api/floors/${f1}`, 'admin');
    expect(del.statusCode).toBe(409);
    expect(errCode(del)).toBe('floor_in_use');
    expect((await state(s.token)).statusCode).toBe(200);
  });

  it('a floor screen with no doctors gets an empty list, not all floors', async () => {
    const f1 = await k.floor(1);
    const f2 = await k.floor(2);
    await doctor(f2, 'Двійка');
    const s = await k.pairScreen('Порожній', f1);
    const body = playerStateSchema.parse((await state(s.token)).json());
    expect(body.floor).toEqual({ number: 1, name: '' });
    expect(body.doctors).toEqual([]);
  });

  it('is rate limited per token', async () => {
    const s = await k.pairScreen();
    let last = 200;
    for (let i = 0; i < 40; i++) last = (await state(s.token)).statusCode;
    expect(last).toBe(429);
  });

  it('a revoked screen gets 401', async () => {
    const s = await k.pairScreen();
    expect((await k.call('DELETE', `/api/screens/${s.id}`, 'admin')).statusCode).toBeLessThan(300);
    expect((await state(s.token)).statusCode).toBe(401);
  });
});
