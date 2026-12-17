// СА-5 (action): the platform owner takes a screen off a client's wall. The token is revoked, the
// player asks for a pairing code again, and the journal gets one row without any secret.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { errCode, PLATFORM_ORIGIN } from '../test-kit.js';
import { makeClientsKit, type ClientsKit } from '../clients/test-support.js';

const TAG = `unp-${randomUUID().slice(0, 8)}`;
let c: ClientsKit;
let a: string;
let b: string;

const token = () => `st_${randomBytes(32).toString('base64url')}`;
const hash = (t: string) => createHash('sha256').update(t).digest('hex');

async function screen(organizationId: string, name: string, t = token(), over: object = {}) {
  const row = await c.k.db.screen.create({
    data: { organizationId, name, tokenHash: hash(t), lastSeenAt: new Date(c.k.now()), ...over },
  });
  return { id: row.id, token: t };
}
const heartbeat = (t: string) =>
  c.k.app.inject({
    method: 'POST',
    url: '/api/player/heartbeat',
    headers: { authorization: `Bearer ${t}` },
    payload: { v: '1.0.0', mode: 'schedule', client: 'browser' },
  });
const unpair = (id: string, who: 'owner' | 'manager' | null = 'owner', body: object = ok()) =>
  c.as(who)('POST', `/screens/${id}/unpair`, body);
const ok = () => ({ reason: 'Екран перенесли в інший кабінет' });
const rows = (entityId: string) =>
  c.k.db.auditLog.findMany({ where: { action: 'screen.unpair', entityId } });

beforeAll(async () => {
  c = await makeClientsKit('punpair', {
    platform: { bulkRateLimit: { max: 30, timeWindowMs: 60_000 } },
  });
  a = await c.client({ name: `${TAG} Альфа` });
  b = await c.client({ name: `${TAG} Бета` });
}, 600_000);
afterAll(async () => {
  await c.close();
});
// ADR 0038: the unpairing needs a fresh authenticator code.
beforeEach(() => c.stepUp('owner'));

describe('POST /screens/:id/unpair', () => {
  it('revokes the token: the player is refused at once; the row stays; one journal row, no secret', async () => {
    const s = await screen(a, 'Хол');
    expect((await heartbeat(s.token)).statusCode).toBe(200);

    const res = await unpair(s.id);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ id: s.id, status: 'unpaired', changed: true });
    expect(res.body).not.toContain(s.token);
    expect(res.body).not.toContain(hash(s.token));

    const row = await c.k.db.screen.findUniqueOrThrow({ where: { id: s.id } });
    expect(row.tokenHash).toBeNull();
    expect(row.name).toBe('Хол');
    const after = await heartbeat(s.token);
    expect(after.statusCode).toBe(401);

    const log = await rows(s.id);
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({
      actorType: 'platform',
      actor: c.k.email('owner'),
      entity: 'screen',
      organizationId: a,
      reason: ok().reason,
      before: { paired: true, screen: 'Хол', client: `${TAG} Альфа` },
      after: { paired: false },
    });
    expect(JSON.stringify(log[0])).not.toContain(s.token);
    expect(JSON.stringify(log[0])).not.toContain(hash(s.token));
  });

  it('drops the live socket of that screen on every call (idempotent)', async () => {
    const close = vi.spyOn(c.k.app.realtime, 'closeScreen');
    const s = await screen(a, 'Сокет');
    await unpair(s.id);
    await unpair(s.id);
    expect(close.mock.calls).toEqual([[s.id], [s.id]]);
    close.mockRestore();
  });

  it('a failing in-memory step still answers 200 with the database updated; a repeat closes the socket', async () => {
    const close = vi.spyOn(c.k.app.realtime, 'closeScreen').mockImplementationOnce(() => {
      throw new Error('boom');
    });
    const s = await screen(a, 'Збій пам’яті');
    const first = await unpair(s.id);
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({ changed: true });
    expect((await c.k.db.screen.findUniqueOrThrow({ where: { id: s.id } })).tokenHash).toBeNull();
    const again = await unpair(s.id);
    expect(again.json()).toMatchObject({ changed: false });
    expect(close.mock.calls).toEqual([[s.id], [s.id]]);
    expect(await rows(s.id)).toHaveLength(1);
    close.mockRestore();
  });

  it('is idempotent: a repeat answers 200 "changed: false" and writes nothing', async () => {
    const s = await screen(a, 'Реєстратура');
    expect((await unpair(s.id)).json()).toMatchObject({ changed: true });
    const again = await unpair(s.id);
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual({ id: s.id, status: 'unpaired', changed: false });
    expect(await rows(s.id)).toHaveLength(1);
  });

  it('of two parallel calls exactly one changes and journals', async () => {
    const s = await screen(a, 'Паралельний');
    const both = await Promise.all([unpair(s.id), unpair(s.id)]);
    expect(both.map((r) => r.statusCode)).toEqual([200, 200]);
    expect(both.filter((r) => (r.json() as { changed: boolean }).changed)).toHaveLength(1);
    expect(await rows(s.id)).toHaveLength(1);
  });

  it('touches only that screen: the screens of the same and of another client keep working', async () => {
    const one = await screen(a, 'Один');
    const same = await screen(a, 'Сусід');
    const other = await screen(b, 'Чужий');
    expect((await unpair(one.id)).statusCode).toBe(200);
    expect((await heartbeat(same.token)).statusCode).toBe(200);
    expect((await heartbeat(other.token)).statusCode).toBe(200);
    expect(await rows(same.id)).toEqual([]);
    expect(await rows(other.id)).toEqual([]);
    const left = await c.k.db.screen.findMany({ where: { id: { in: [same.id, other.id] } } });
    expect(left.every((r) => r.tokenHash !== null)).toBe(true);
  });

  it.each(['suspended', 'closed'] as const)(
    'works for a client whose access is %s (the platform manages it)',
    async (status) => {
      const org = await c.client({ name: `${TAG} ${status}` });
      await c.k.db.entitlement.create({
        data: {
          organizationId: org,
          productCode: 'medical',
          limits: { screens: 3, branches: 1, users: 1 },
          startsAt: new Date('2026-01-01T00:00:00Z'),
          endsAt: new Date('2027-01-31T21:59:59.999Z'),
          status,
          createdBy: 'system',
        },
      });
      const s = await screen(org, 'Екран');
      expect((await unpair(s.id)).statusCode).toBe(200);
      expect((await heartbeat(s.token)).statusCode).toBe(401);
      expect(await rows(s.id)).toHaveLength(1);
    },
  );

  it('a screen that never paired (code only) is already unpaired: nothing to do', async () => {
    const row = await c.k.db.screen.create({
      data: { organizationId: a, name: 'Новий', tokenHash: null, pairCode: '987655' },
    });
    expect((await unpair(row.id)).json()).toMatchObject({ changed: false });
    expect(await rows(row.id)).toEqual([]);
    expect((await c.k.db.screen.findUniqueOrThrow({ where: { id: row.id } })).pairCode).toBe(
      '987655',
    );
  });
});

describe('refusals', () => {
  it('manager 403 and nothing changes; anonymous 401', async () => {
    const s = await screen(a, 'Лише власник');
    const m = await unpair(s.id, 'manager');
    expect([m.statusCode, errCode(m)]).toEqual([403, 'forbidden']);
    expect((await unpair(s.id, null)).statusCode).toBe(401);
    expect((await heartbeat(s.token)).statusCode).toBe(200);
    expect(await rows(s.id)).toEqual([]);
  });

  it.each([{}, { reason: '' }, { reason: '   ' }, { reason: 'x'.repeat(501) }, { reason: 1 }])(
    '400 without a usable reason %j: nothing changes',
    async (body) => {
      const s = await screen(a, 'Без причини');
      const res = await unpair(s.id, 'owner', body);
      expect(res.statusCode).toBe(400);
      expect((await heartbeat(s.token)).statusCode).toBe(200);
      expect(await rows(s.id)).toEqual([]);
    },
  );

  it('400 for extra fields and for control characters in the reason', async () => {
    const s = await screen(a, 'Зайве');
    expect((await unpair(s.id, 'owner', { ...ok(), tokenHash: null })).statusCode).toBe(400);
    expect(
      (await unpair(s.id, 'owner', { reason: `a${String.fromCharCode(0x202e)}b` })).statusCode,
    ).toBe(400);
    expect((await heartbeat(s.token)).statusCode).toBe(200);
  });

  it('404 for an unknown screen, 400 for a malformed id; never a 500', async () => {
    expect((await unpair('nope')).statusCode).toBe(404);
    expect((await unpair('a b')).statusCode).toBe(400);
    expect((await unpair('x'.repeat(65))).statusCode).toBe(400);
  });

  it('404 for a screen of a deleted client (it is not in the list either)', async () => {
    const org = await c.client({ name: `${TAG} видалений` });
    const s = await screen(org, 'Екран');
    await c.k.db.organization.update({ where: { id: org }, data: { deletedAt: new Date() } });
    expect((await unpair(s.id)).statusCode).toBe(404);
    const row = await c.k.db.screen.findUniqueOrThrow({ where: { id: s.id } });
    expect(row.tokenHash).toBe(hash(s.token));
    expect(await rows(s.id)).toEqual([]);
  });

  it('a foreign Origin is refused (CSRF)', async () => {
    const s = await screen(a, 'CSRF');
    const cookie = await c.k.session(await c.k.user('csrf-owner', 'owner'));
    const res = await c.k.app.inject({
      method: 'POST',
      url: `/api/platform/screens/${s.id}/unpair`,
      headers: { origin: 'https://evil.example.org', cookie },
      payload: ok(),
    });
    expect(res.statusCode).toBe(403);
    expect(errCode(res)).toBe('csrf_origin');
    expect(await rows(s.id)).toEqual([]);
    expect((await heartbeat(s.token)).statusCode).toBe(200);
  });
});

describe('rate limit', () => {
  it('the per-user window counts across addresses (after the guard)', async () => {
    const limited = await makeClientsKit('punpair-pu', {
      platform: { bulkRateLimit: { max: 2, timeWindowMs: 60_000 } },
    });
    try {
      const user = await limited.k.user('pu-owner', 'owner');
      const cookie = await limited.k.session(user);
      await limited.k.stepUp(user, cookie);
      const call = (ip: string) =>
        limited.k.app.inject({
          method: 'POST',
          url: '/api/platform/screens/missing/unpair',
          headers: { origin: PLATFORM_ORIGIN, cookie },
          payload: ok(),
          remoteAddress: ip,
        });
      expect((await call('203.0.113.1')).statusCode).toBe(404);
      expect((await call('203.0.113.2')).statusCode).toBe(404);
      expect((await call('203.0.113.3')).statusCode).toBe(429);
    } finally {
      await limited.close();
    }
  });

  it('429 after the window is used up', async () => {
    const limited = await makeClientsKit('punpair-rl', {
      platform: { bulkRateLimit: { max: 2, timeWindowMs: 60_000 } },
    });
    try {
      const org = await limited.client();
      await limited.stepUp('owner');
      const call = (id: string) => limited.as('owner')('POST', `/screens/${id}/unpair`, ok());
      const codes = [];
      for (let i = 0; i < 4; i++) codes.push((await call('missing')).statusCode);
      expect(codes).toEqual([404, 404, 429, 429]);
      expect(org).toBeTruthy();
    } finally {
      await limited.close();
    }
  });
});
