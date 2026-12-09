// ДП-6 / СА-15: the screen limit holds when a screen is connected; connected screens and the alerts
// never depend on the access (ДП-5).
import type { PlayerState } from '@medtablo/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { invalidateEntitlements } from '../platform/entitlements/index.js';
import { gateAlertsByAccess } from './alert-gate.js';
import type { AlertReader } from './player-state.js';
import type { Entitlements } from '../platform/entitlements/index.js';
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

describe('real alerts by the access status (ДП-5: only closed turns them off)', () => {
  // The test alert route is a cabinet write and is refused in suspended/closed (ADR 0021); the
  // service call below stands for a real alert from the poller.
  const stateAlert = async (token: string) => {
    const state = await k.player('GET', '/api/player/state', { token });
    expect(state.statusCode).toBe(200);
    return (state.json() as PlayerState).alert;
  };
  const withAlert = async (status: 'active' | 'suspended' | 'closed' | null) => {
    await grant(2);
    const screen = await k.pairScreen('A');
    if (status) await grant(2, status);
    else await k.db.entitlement.deleteMany({ where: { organizationId: k.ids.org } });
    invalidateEntitlements(k.ids.org);
    await k.app.alerts.setTest(k.ids.org, 'red', { actor: 'test' });
    return screen;
  };
  const clear = async () => {
    await k.app.alerts.setTest(k.ids.org, null, { actor: 'test' });
    await k.app.alerts.idle();
  };

  it.each(['active', 'suspended'] as const)('%s: the boards show the alert', async (status) => {
    const screen = await withAlert(status);
    try {
      expect(await stateAlert(screen.token)).toMatchObject({ level: 'red', source: 'test' });
    } finally {
      await clear();
    }
  });

  it('no access record: the boards show the alert', async () => {
    const screen = await withAlert(null);
    try {
      expect(await stateAlert(screen.token)).toMatchObject({ level: 'red' });
    } finally {
      await clear();
    }
  });

  it('closed: no alert on the boards, the schedule still comes', async () => {
    const screen = await withAlert('closed');
    try {
      const alert = await stateAlert(screen.token);
      expect(alert).toMatchObject({ level: 'none' });
    } finally {
      await clear();
    }
  });

  it('the alert returns when a new access replaces the closed one (version bumped by touch)', async () => {
    const screen = await withAlert('closed');
    try {
      expect(await stateAlert(screen.token)).toMatchObject({ level: 'none' });
      await grant(2, 'active');
      k.app.changes.touch(k.ids.org);
      expect(await stateAlert(screen.token)).toMatchObject({ level: 'red' });
    } finally {
      await clear();
    }
  });

  it('another organization closed changes nothing here', async () => {
    await grant(0, 'closed', k.ids.other);
    const screen = await withAlert(null);
    try {
      expect(await stateAlert(screen.token)).toMatchObject({ level: 'red' });
    } finally {
      await clear();
    }
  });
});

describe('the alert gate fails open', () => {
  it('an unreadable access shows the real alert, an explicit closed does not', async () => {
    const entitlements = {
      state: () => Promise.reject(new Error('boom')),
    } as unknown as Entitlements;
    const real = {
      playerAlert: async () => ({ level: 'red', source: 'api' }),
    } as unknown as AlertReader;
    const warns: unknown[] = [];
    const gate = gateAlertsByAccess(real, entitlements, { warn: (o) => warns.push(o) });
    expect(await gate.playerAlert('o')).toMatchObject({ level: 'red' });
    expect(await gate.playerAlert('o')).toMatchObject({ level: 'red' });
    expect(warns).toHaveLength(1); // rate-limited, no spam
    expect(JSON.stringify(warns)).not.toContain('boom');
    const closed = {
      state: async () => ({ status: 'closed' }),
    } as unknown as Entitlements;
    expect(await gateAlertsByAccess(real, closed).playerAlert('o')).toMatchObject({
      level: 'none',
    });
  });
});
