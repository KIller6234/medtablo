// ДП-6 / СА-15: the screen limit holds when a screen is connected; connected screens and the alerts
// never depend on the access (ДП-5).
import type { PlayerState } from '@medtablo/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { invalidateEntitlements } from '../platform/entitlements/index.js';
import { errCode, makeKit, type Kit } from './test-kit.js';

let k: Kit;

async function grant(
  screens: number,
  status: 'active' | 'suspended' | 'closed' = 'active',
  organizationId = k.ids.org,
) {
  await k.db.entitlement.deleteMany({ where: { organizationId } });
  await k.db.entitlement.create({
    data: {
      organizationId,
      productCode: 'medical',
      limits: { screens, branches: 5, users: 50 },
      startsAt: new Date(k.clock.now() - 86_400_000),
      endsAt: new Date(k.clock.now() + 86_400_000),
      status,
      createdBy: 'system',
    },
  });
  invalidateEntitlements(organizationId);
}
async function cap(maxScreens: number | null) {
  await k.db.organization.update({ where: { id: k.ids.org }, data: { maxScreens } });
  invalidateEntitlements(k.ids.org);
}
const pair = (code: string, who = 'admin') =>
  k.call('POST', '/api/screens/pair', who, { code, name: 'Екран', floorId: null });
const connect = async () => pair((await k.request()).code);
const count = () => k.db.screen.count({ where: { organizationId: k.ids.org } });
const wipe = async () => {
  await k.db.entitlement.deleteMany({
    where: { organizationId: { in: [k.ids.org, k.ids.other] } },
  });
  await cap(null);
};

beforeAll(async () => {
  k = await makeKit({ prefix: 'sclim' });
}, 600_000);
beforeEach(async () => {
  await k.reset();
  await wipe();
  for (const who of ['admin', 'other']) await k.login(who);
});
afterAll(async () => {
  await wipe();
  await k.close();
});

describe('screen limit when pairing', () => {
  it('refuses the screen over the limit and keeps the code usable', async () => {
    await grant(1);
    expect((await connect()).statusCode).toBe(201);
    const { code } = await k.request();
    const refused = await pair(code);
    expect(refused.statusCode, refused.body).toBe(409);
    expect(refused.json()).toMatchObject({
      error: {
        code: 'limit_reached',
        message: 'Ваш тариф дозволяє 1 екран, зверніться до адміністратора платформи',
      },
    });
    expect(await count()).toBe(1);
    await grant(2);
    expect((await pair(code)).statusCode).toBe(201);
  });

  it('two parallel pairings cannot both take the last place', async () => {
    await grant(2);
    expect((await connect()).statusCode).toBe(201);
    for (let round = 0; round < 3; round++) {
      const codes = [(await k.request()).code, (await k.request()).code];
      const results = await Promise.all(codes.map((c) => pair(c)));
      expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409]);
      expect(errCode(results.find((r) => r.statusCode === 409)!)).toBe('limit_reached');
      expect(await count()).toBe(2);
      const created = results.find((r) => r.statusCode === 201)!.json() as { id: string };
      await k.db.screen.delete({ where: { id: created.id } });
    }
  });

  it('applies the organization cap without any access, and no limit without a cap', async () => {
    expect((await connect()).statusCode).toBe(201);
    expect((await connect()).statusCode).toBe(201);
    await cap(2);
    const refused = await connect();
    expect(errCode(refused)).toBe('limit_reached');
    expect(refused.body).toContain('2 екрани');
  });

  it('takes the stricter of the cap and the access', async () => {
    await grant(5);
    await cap(0);
    expect(errCode(await connect())).toBe('limit_reached');
  });

  it('a closed access connects nothing new', async () => {
    await grant(5, 'closed');
    const refused = await connect();
    expect(refused.statusCode).toBe(403);
    expect(errCode(refused)).toBe('access_closed');
    expect(await count()).toBe(0);
  });

  it('keeps connected screens working over a lowered limit', async () => {
    await grant(2);
    const first = await k.pairScreen('A');
    await k.pairScreen('B');
    await grant(0);
    const state = await k.player('GET', '/api/player/state', { token: first.token });
    expect(state.statusCode).toBe(200);
    expect(await count()).toBe(2);
  });

  it('the access of another organization changes nothing here', async () => {
    await grant(0, 'closed', k.ids.other);
    expect((await connect()).statusCode).toBe(201);
  });
});

describe('alerts do not depend on the access', () => {
  it('a suspended organization still gets the test alert on its screens', async () => {
    await grant(2);
    const screen = await k.pairScreen('A');
    await grant(2, 'suspended');
    await k.app.alerts.setTest(k.ids.org, 'red', { actor: 'test' });
    try {
      const state = await k.player('GET', '/api/player/state', { token: screen.token });
      expect(state.statusCode).toBe(200);
      expect((state.json() as PlayerState).alert).toMatchObject({ level: 'red', source: 'test' });
    } finally {
      await k.app.alerts.setTest(k.ids.org, null, { actor: 'test' });
      await k.app.alerts.idle();
    }
  });
});
