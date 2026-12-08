// ДП-6 / СА-15: the user limit holds when a client account is created.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { invalidateEntitlements } from '../platform/entitlements/index.js';
import { errCode, makeKit, type Kit } from '../screens/test-kit.js';

let k: Kit;
/** The kit signs in four accounts in the organization. */
const EXISTING = 4;

async function grant(users: number, status: 'active' | 'closed' = 'active') {
  await k.db.entitlement.deleteMany({ where: { organizationId: k.ids.org } });
  await k.db.entitlement.create({
    data: {
      organizationId: k.ids.org,
      productCode: 'medical',
      limits: { screens: 5, branches: 5, users },
      startsAt: new Date(Date.now() - 86_400_000),
      endsAt: new Date(Date.now() + 86_400_000),
      status,
      createdBy: 'system',
    },
  });
  invalidateEntitlements(k.ids.org);
}
async function cap(maxUsers: number | null) {
  await k.db.organization.update({ where: { id: k.ids.org }, data: { maxUsers } });
  invalidateEntitlements(k.ids.org);
}
const create = (login: string) =>
  k.call('POST', '/api/users', 'admin', {
    login: `uslim-new-${login}`,
    role: 'viewer',
    password: 'Another-Long-Passw0rd',
  });
const count = () => k.db.user.count({ where: { organizationId: k.ids.org } });
const wipe = async () => {
  await k.db.entitlement.deleteMany({ where: { organizationId: k.ids.org } });
  await k.db.user.deleteMany({ where: { login: { startsWith: 'uslim-new-' } } });
  await cap(null);
};

beforeAll(async () => {
  k = await makeKit({
    prefix: 'uslim',
    app: { passwordRateLimit: { max: 1000, windowMs: 60_000 } },
  });
  await k.login('admin');
}, 600_000);
beforeEach(wipe);
afterAll(async () => {
  await wipe();
  await k.close();
});

describe('user limit', () => {
  it('refuses the account over the limit with the number', async () => {
    await grant(EXISTING + 1);
    expect((await create('a')).statusCode).toBe(201);
    const refused = await create('b');
    expect(refused.statusCode, refused.body).toBe(409);
    expect(refused.json()).toMatchObject({
      error: {
        code: 'limit_reached',
        message: 'Ваш тариф дозволяє 5 користувачів, зверніться до адміністратора платформи',
      },
    });
    expect(await count()).toBe(EXISTING + 1);
  });

  it('two parallel creations cannot both take the last place', async () => {
    await grant(EXISTING + 1);
    for (let round = 0; round < 3; round++) {
      const results = await Promise.all([create(`p${round}`), create(`q${round}`)]);
      expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409]);
      expect(errCode(results.find((r) => r.statusCode === 409)!)).toBe('limit_reached');
      expect(await count()).toBe(EXISTING + 1);
      await k.db.user.deleteMany({ where: { login: { startsWith: 'uslim-new-' } } });
    }
  });

  it('applies the organization cap without any access', async () => {
    await cap(EXISTING);
    expect(errCode(await create('a'))).toBe('limit_reached');
    await cap(null);
    expect((await create('a')).statusCode).toBe(201);
  });

  it('a closed access creates nobody', async () => {
    await grant(50, 'closed');
    const refused = await create('a');
    expect(refused.statusCode).toBe(403);
    expect(errCode(refused)).toBe('access_closed');
  });

  it('still reports a taken login', async () => {
    expect((await create('a')).statusCode).toBe(201);
    expect(errCode(await create('a'))).toBe('login_taken');
  });
});
