// Deleting a client is soft: the rows stay, but nothing of it works or is counted any more.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_COOKIE } from '../../auth/cookies.js';
import { hashPassword } from '../../auth/passwords.js';
import { hashToken } from '../../auth/token.js';
import { runAccessStatusJob } from '../../jobs/access-status.js';
import { createAttempts } from '../../screens/attempts.js';
import { createKnownTokens } from '../../screens/known-tokens.js';
import { DEFAULT_LIMITS } from '../../screens/limits.js';
import { createPairService } from '../../screens/pair-service.js';
import { createMemoryPairingStore } from '../../screens/pairing-store.js';
import { createEntitlements } from '../entitlements/index.js';
import { CLIENT_ORIGIN, errCode } from '../test-kit.js';
import { makeClientsKit, type ClientsKit } from './test-support.js';

const TAG = `del-${randomUUID().slice(0, 8)}`;
const PASSWORD = 'Correct-horse-battery-9';
let c: ClientsKit;
const secret = () => randomBytes(32).toString('base64url');
const screenToken = () => `st_${secret()}`;
const hash = (t: string) => createHash('sha256').update(t).digest('hex');
const later = new Date('2030-01-01T00:00:00Z');

beforeAll(async () => {
  c = await makeClientsKit('pdelete', {
    platform: { bulkRateLimit: { max: 200, timeWindowMs: 60_000 } },
  });
}, 600_000);
afterAll(async () => {
  await c.k.db.impersonationTicket.deleteMany({ where: { organizationId: { in: c.created } } });
  await c.close();
});
beforeEach(() => c.stepUp('owner'));

const owner = () => c.as('owner');
const nameOf = async (id: string) =>
  (await c.k.db.organization.findUniqueOrThrow({ where: { id } })).name;
const remove = async (id: string, over: object = {}, who: 'owner' | 'manager' | null = 'owner') =>
  c.as(who)('POST', `/clients/${id}/delete`, {
    confirmName: await nameOf(id).catch(() => 'x'),
    reason: 'договір розірвано',
    ...over,
  });

const access = (organizationId: string, status: string, endsAt: Date = later) =>
  c.k.db.entitlement.create({
    data: {
      organizationId,
      productCode: 'medical',
      limits: { screens: 3, branches: 1, users: 1 },
      startsAt: new Date('2025-01-01T00:00:00Z'),
      endsAt,
      status: status as 'active',
      createdBy: 'system',
    },
  });
const deletedAt = async (id: string) =>
  (await c.k.db.organization.findUniqueOrThrow({ where: { id } })).deletedAt;

/** Holds the lock of a deletion that has not committed yet while `act` runs. */
async function duringDeletion<T>(id: string, act: () => Promise<T>): Promise<T> {
  let result!: Promise<T>;
  await c.k.db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Organization" WHERE id = ${id} FOR UPDATE`;
    await tx.organization.update({ where: { id }, data: { deletedAt: new Date() } });
    result = act();
    result.catch(() => undefined);
    await new Promise((r) => setTimeout(r, 300));
  });
  return result;
}

async function clinic(label: string) {
  const id = await c.client({ name: `${TAG} ${label}` });
  const login = `${TAG}-${randomUUID().slice(0, 8)}`;
  const user = await c.k.db.user.create({
    data: {
      organizationId: id,
      login,
      name: 'o',
      role: 'owner',
      passwordHash: await hashPassword(PASSWORD),
    },
  });
  const cookie = secret();
  await c.k.db.session.create({
    data: {
      organizationId: id,
      userId: user.id,
      tokenHash: hashToken(cookie),
      expiresAt: later,
    },
  });
  const token = screenToken();
  const screen = await c.k.db.screen.create({
    data: { organizationId: id, name: 'Хол', tokenHash: hash(token) },
  });
  const slug = `${TAG}-${randomUUID().slice(0, 8)}`;
  await c.k.db.organization.update({ where: { id }, data: { slug } });
  return { id, user, login, cookie, token, screen, slug };
}

const me = (cookie: string) =>
  c.k.app.inject({
    method: 'GET',
    url: '/api/auth/me',
    headers: { cookie: `${SESSION_COOKIE}=${cookie}` },
  });
const signIn = (login: string, address?: string) =>
  c.k.app.inject({
    method: 'POST',
    url: '/api/auth/login',
    headers: { origin: CLIENT_ORIGIN },
    payload: { login, password: PASSWORD, ...(address ? { clinic: address } : {}) },
  });
const heartbeat = (token: string) =>
  c.k.app.inject({
    method: 'POST',
    url: '/api/player/heartbeat',
    headers: { authorization: `Bearer ${token}` },
    payload: { v: '1.0.0', mode: 'schedule', client: 'browser' },
  });

describe('POST /clients/:id/delete', () => {
  it('marks the client deleted and revokes everything, leaving the rows and other clients', async () => {
    const a = await clinic('Альфа');
    const b = await clinic('Бета');
    const invitation = await c.k.db.invitation.create({
      data: {
        organizationId: a.id,
        email: 'new@example.org',
        role: 'admin',
        tokenHash: hashToken(secret()),
        expiresAt: later,
        invitedByUserId: a.user.id,
      },
    });
    await c.k.db.passwordResetToken.create({
      data: {
        organizationId: a.id,
        userId: a.user.id,
        tokenHash: hashToken(secret()),
        expiresAt: later,
      },
    });
    const staff = await c.k.db.platformUser.findUniqueOrThrow({
      where: { email: c.k.email('owner') },
    });
    const support = secret();
    await c.k.db.session.create({
      data: {
        organizationId: a.id,
        userId: a.user.id,
        tokenHash: hashToken(support),
        expiresAt: later,
        impersonatedBy: staff.id,
      },
    });
    await c.k.db.impersonationTicket.create({
      data: {
        tokenHash: hashToken(secret()),
        platformUserId: staff.id,
        organizationId: a.id,
        createdAt: new Date(),
        expiresAt: new Date(Date.now() + 30_000),
      },
    });
    expect((await me(a.cookie)).statusCode).toBe(200);
    expect((await heartbeat(a.token)).statusCode).toBe(200);
    const close = vi.spyOn(c.k.app.realtime, 'closeScreen');
    const closeAll = vi.spyOn(c.k.app.realtime, 'closeOrganization');

    const res = await remove(a.id);
    expect(res.statusCode).toBe(200);
    expect(close).toHaveBeenCalledWith(a.screen.id);
    expect(closeAll).toHaveBeenCalledWith(a.id);
    close.mockRestore();
    closeAll.mockRestore();

    const org = await c.k.db.organization.findUniqueOrThrow({ where: { id: a.id } });
    expect(org.deletedAt).not.toBeNull();
    expect(org.slug).toBe(a.slug);
    const where = { organizationId: a.id };
    expect(await c.k.db.user.count({ where })).toBe(1);
    expect(await c.k.db.session.count({ where })).toBe(0);
    expect(await c.k.db.impersonationTicket.count({ where })).toBe(0);
    expect(await c.k.db.passwordResetToken.count({ where })).toBe(0);
    expect(
      (await c.k.db.invitation.findUniqueOrThrow({ where: { id: invitation.id } })).revokedAt,
    ).not.toBeNull();
    expect(
      (await c.k.db.screen.findUniqueOrThrow({ where: { id: a.screen.id } })).tokenHash,
    ).toBeNull();

    expect((await me(a.cookie)).statusCode).toBe(401);
    expect((await me(support)).statusCode).toBe(401);
    expect((await signIn(a.login)).statusCode).toBe(401);
    expect((await signIn(a.login, a.slug)).statusCode).toBe(401);
    expect((await heartbeat(a.token)).statusCode).toBe(401);
    const status = await c.k.app.inject({
      method: 'GET',
      url: '/api/player/pair/status',
      headers: { authorization: `Bearer ${a.token}` },
    });
    expect(status.json()).toMatchObject({ status: 'unknown' });

    const log = await c.k.db.auditLog.findMany({ where: { ...where, action: 'client.delete' } });
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({
      actor: c.k.email('owner'),
      entity: 'organization',
      entityId: a.id,
      reason: 'договір розірвано',
    });
    expect(JSON.stringify(log[0])).not.toMatch(new RegExp(`${hash(a.token)}|argon2`));
    expect(await c.k.db.auditLog.count({ where: { ...where, action: 'impersonation.end' } })).toBe(
      1,
    );

    expect((await me(b.cookie)).statusCode).toBe(200);
    expect((await heartbeat(b.token)).statusCode).toBe(200);
    expect((await signIn(b.login, b.slug)).statusCode).toBe(200);
  });

  it('is gone from the lists, the dashboard, the screens, the card and the bulk change', async () => {
    const a = await clinic('Гамма');
    const live = await clinic('Дзета');
    const row = await access(a.id, 'closed');
    const soon = new Date(c.k.now() + 3_600_000);
    await access(live.id, 'active', soon);
    const dashboard = async () => (await owner()('GET', '/dashboard')).json();
    const expiring = async () =>
      ((await dashboard()).expiring.items as { clientId: string }[]).map((i) => i.clientId);
    const before = (await dashboard()).screens.paired as number;
    expect((await remove(a.id)).statusCode).toBe(200);
    expect((await dashboard()).screens.paired).toBe(before - 1);

    // Even a row left open must not show up: it is made open after the fact.
    await c.k.db.entitlement.update({
      where: { id: row.id },
      data: { status: 'active', endsAt: soon },
    });
    expect(await expiring()).toContain(live.id);
    expect(await expiring()).not.toContain(a.id);

    const search = `search=${encodeURIComponent(TAG + ' Гамма')}`;
    expect((await owner()('GET', `/clients?${search}`)).json().total).toBe(0);
    expect((await owner()('GET', `/screens?${search}`)).json().total).toBe(0);
    expect((await owner()('GET', '/screens/clients')).body).not.toContain(a.id);
    for (const path of ['', '/history', '/access-schedule', '/branding']) {
      expect((await owner()('GET', `/clients/${a.id}${path}`)).statusCode).toBe(404);
    }
    await c.stepUp('owner');
    const bulk = await owner()('POST', '/entitlements/bulk-extend', {
      requestId: randomUUID(),
      clientIds: [a.id],
      productCode: 'medical',
      months: 1,
      reason: 'r',
    });
    expect(bulk.json()).toMatchObject({ ok: 0, skipped: 1 });
    await c.k.db.entitlement.update({
      where: { id: row.id },
      data: { endsAt: new Date('2025-02-01T00:00:00Z') },
    });
    const job = await runAccessStatusJob({ db: c.k.db, organizationIds: [a.id] });
    expect(job.changed).toBe(0);
  });

  it.each(['trial', 'active', 'past_due', 'suspended'])(
    'is refused while an access is %s',
    async (status) => {
      const a = await clinic(status);
      await access(a.id, 'closed');
      await c.k.db.entitlement.deleteMany({ where: { organizationId: a.id } });
      await access(a.id, status);
      const res = await remove(a.id);
      expect([res.statusCode, errCode(res)]).toEqual([409, 'access_open']);
      expect(res.json().error.message).toContain('Спершу закрийте доступ');
      expect(await deletedAt(a.id)).toBeNull();
      expect((await heartbeat(a.token)).statusCode).toBe(200);
    },
  );

  it('refuses the invitation and the reset link afterwards', async () => {
    const a = await clinic('Ета');
    const invite = secret();
    const reset = secret();
    await c.k.db.invitation.create({
      data: {
        organizationId: a.id,
        email: 'late@example.org',
        role: 'admin',
        tokenHash: hashToken(invite),
        expiresAt: later,
        invitedByUserId: a.user.id,
      },
    });
    await c.k.db.passwordResetToken.create({
      data: {
        organizationId: a.id,
        userId: a.user.id,
        tokenHash: hashToken(reset),
        expiresAt: later,
      },
    });
    expect((await remove(a.id)).statusCode).toBe(200);
    const post = (url: string, payload: object) =>
      c.k.app.inject({ method: 'POST', url, headers: { origin: CLIENT_ORIGIN }, payload });
    const accepted = await post('/api/auth/invitations/accept', {
      token: invite,
      login: `${TAG}-late`,
      name: 'Пізній',
      password: PASSWORD,
    });
    expect(accepted.statusCode).toBe(400);
    expect(errCode(accepted)).toMatch(/invitation/);
    const confirmed = await post('/api/auth/password-reset/confirm', {
      token: reset,
      password: `${PASSWORD}-new`,
    });
    expect(confirmed.statusCode).toBe(400);
    expect(await c.k.db.user.count({ where: { organizationId: a.id } })).toBe(1);
  });

  it('refuses an owner invitation that runs at the same moment', async () => {
    const id = await c.client();
    await c.stepUp('owner');
    const res = await duringDeletion(id, async () =>
      owner()('POST', `/clients/${id}/owner-invitation`, {
        email: `${TAG}@example.org`,
        reason: 'r',
      }),
    );
    expect(res.statusCode).toBe(404);
    expect(await c.k.db.invitation.count({ where: { organizationId: id } })).toBe(0);
  });

  it('refuses a screen pairing that runs at the same moment', async () => {
    const id = await c.client();
    const store = createMemoryPairingStore({ ttlMs: 60_000, globalLive: 10, ipLive: 10 }, Date.now);
    const pairing = createPairService({
      db: c.k.db,
      store,
      attempts: createAttempts(DEFAULT_LIMITS, Date.now),
      known: createKnownTokens(),
      clock: Date.now,
      entitlements: createEntitlements({ db: c.k.db }),
    });
    const { code } = pairing.requestPair({ client: 'browser', v: '1' }, 'ip');
    const paired = duringDeletion(id, () =>
      pairing.pair(
        { id: 'u', organizationId: id },
        { code, name: 'Хол', floorId: null },
        { onWrite: () => undefined },
      ),
    );
    await expect(paired).rejects.toMatchObject({ statusCode: 404 });
    expect(await c.k.db.screen.count({ where: { organizationId: id } })).toBe(0);
  });

  it('gives the public logo no more', async () => {
    const id = await c.client();
    const address = { sha256: 'a'.repeat(64), token: randomBytes(16).toString('hex') };
    await c.k.db.organizationLogo.create({
      data: {
        organizationId: id,
        mime: 'image/png',
        data: new Uint8Array([1]),
        width: 1,
        height: 1,
        bytes: 1,
        ...address,
      },
    });
    const get = () => c.k.app.inject(`/api/player/logo/${address.sha256}-${address.token}`);
    expect((await get()).statusCode).toBe(200);
    expect((await remove(id)).statusCode).toBe(200);
    expect((await get()).statusCode).toBe(404);
  });

  it('removes the board background picture of the client and keeps the picture of another (ADR 0045)', async () => {
    const a = await clinic('Фон-А');
    const b = await clinic('Фон-Б');
    const tokens = new Map<string, string>();
    for (const id of [a.id, b.id]) {
      const token = randomBytes(16).toString('hex');
      tokens.set(id, token);
      await c.k.db.organizationBackground.create({
        data: {
          organizationId: id,
          mime: 'image/webp',
          data: new Uint8Array([1]),
          width: 1,
          height: 1,
          bytes: 1,
          sha256: 'c'.repeat(64),
          token,
        },
      });
    }
    const get = (id: string) =>
      c.k.app.inject(`/api/player/logo/${'c'.repeat(64)}-${tokens.get(id)!}`);
    expect((await get(a.id)).statusCode).toBe(200);
    expect((await remove(a.id)).statusCode).toBe(200);
    expect(await c.k.db.organizationBackground.count({ where: { organizationId: a.id } })).toBe(0);
    expect((await get(a.id)).statusCode).toBe(404);
    expect(await c.k.db.organizationBackground.count({ where: { organizationId: b.id } })).toBe(1);
    expect((await get(b.id)).statusCode).toBe(200);
  });

  it('removes the own mail texts of the client and keeps those of the others (ADR 0044)', async () => {
    const a = await clinic('Лист-А');
    const b = await clinic('Лист-Б');
    for (const id of [a.id, b.id]) {
      await c.k.db.mailTemplate.create({
        data: {
          organizationId: id,
          kind: 'invitation',
          lang: 'uk',
          subject: 'Тема',
          body: '{{link}}',
          updatedBy: 'x',
        },
      });
    }
    expect((await remove(a.id)).statusCode).toBe(200);
    expect(await c.k.db.mailTemplate.count({ where: { organizationId: a.id } })).toBe(0);
    expect(await c.k.db.mailTemplate.count({ where: { organizationId: b.id } })).toBe(1);
  });

  it('removes the support requests, messages, files and team notes of the client only (ADR 0047)', async () => {
    const a = await clinic('Підтримка-А');
    const b = await clinic('Підтримка-Б');
    for (const id of [a.id, b.id]) {
      const ticket = await c.k.db.supportTicket.create({
        data: { organizationId: id, subject: 'Тема', createdBy: 'u', createdByName: 'U' },
      });
      const message = await c.k.db.supportMessage.create({
        data: {
          organizationId: id,
          ticketId: ticket.id,
          author: 'client',
          authorId: 'u',
          authorName: 'U',
          body: 'x',
        },
      });
      await c.k.db.supportAttachment.create({
        data: {
          organizationId: id,
          ticketId: ticket.id,
          messageId: message.id,
          name: 'a.png',
          mime: 'image/png',
          bytes: 3,
          sha256: 'x',
          data: Buffer.from([1, 2, 3]),
        },
      });
      await c.k.db.supportNote.create({
        data: {
          organizationId: id,
          ticketId: ticket.id,
          authorId: 'p',
          authorName: 'P',
          body: 'n',
        },
      });
    }
    expect((await remove(a.id)).statusCode).toBe(200);
    for (const [id, left] of [
      [a.id, 0],
      [b.id, 1],
    ] as const) {
      const where = { organizationId: id };
      expect(await c.k.db.supportTicket.count({ where })).toBe(left);
      expect(await c.k.db.supportMessage.count({ where })).toBe(left);
      expect(await c.k.db.supportAttachment.count({ where })).toBe(left);
      expect(await c.k.db.supportNote.count({ where })).toBe(left);
    }
    await c.k.db.supportNote.deleteMany({ where: { organizationId: b.id } });
  });

  it('removes the own fields of the client only (ADR 0049)', async () => {
    const a = await clinic('Поля-А');
    const b = await clinic('Поля-Б');
    for (const id of [a.id, b.id]) {
      await c.k.db.customField.create({
        data: {
          organizationId: id,
          productCode: 'medical',
          key: 'x_a',
          definition: {},
          sortOrder: 0,
        },
      });
    }
    expect((await remove(a.id)).statusCode).toBe(200);
    expect(await c.k.db.customField.count({ where: { organizationId: a.id } })).toBe(0);
    expect(await c.k.db.customField.count({ where: { organizationId: b.id } })).toBe(1);
    await c.k.db.customField.deleteMany({ where: { organizationId: b.id } });
  });

  it('removes the offline-letter settings and state of the client only (ADR 0046)', async () => {
    const a = await clinic('Офлайн-А');
    const b = await clinic('Офлайн-Б');
    for (const id of [a.id, b.id]) {
      await c.k.db.offlineNotifySettings.create({
        data: { organizationId: id, enabled: true, updatedBy: 'x' },
      });
      const screen = await c.k.db.screen.create({ data: { organizationId: id, name: 'Екран' } });
      await c.k.db.screenOfflineNotice.create({
        data: { organizationId: id, screenId: screen.id, episodeSeenAt: new Date() },
      });
    }
    expect((await remove(a.id)).statusCode).toBe(200);
    for (const [id, left] of [
      [a.id, 0],
      [b.id, 1],
    ] as const) {
      expect(await c.k.db.offlineNotifySettings.count({ where: { organizationId: id } })).toBe(
        left,
      );
      expect(await c.k.db.screenOfflineNotice.count({ where: { organizationId: id } })).toBe(left);
    }
  });

  it('keeps the address taken', async () => {
    const a = await clinic('Дельта');
    await remove(a.id);
    const res = await owner()('POST', '/clients', {
      name: 'x',
      region: 1,
      slug: a.slug,
      reason: 'r',
    });
    expect([res.statusCode, errCode(res)]).toEqual([409, 'slug_taken']);
    expect((await c.k.app.inject(`/api/public/branding/${a.slug}`)).body).not.toContain(TAG);
  });

  it('wants the exact name (NFC, trimmed) and a reason', async () => {
    const id = await c.client({ name: `${TAG} Ї` });
    for (const over of [{ confirmName: `${TAG} І` }, { confirmName: '' }, { reason: ' ' }]) {
      expect((await remove(id, over)).statusCode).toBe(400);
    }
    expect((await c.k.db.organization.findUniqueOrThrow({ where: { id } })).deletedAt).toBeNull();
    const res = await remove(id, { confirmName: `  ${TAG} Ї `.normalize('NFD') });
    expect(res.statusCode).toBe(200);
  });

  it('404 for a repeat and for an unknown client', async () => {
    const id = await c.client();
    const name = await nameOf(id);
    const both = await Promise.all([remove(id), remove(id)]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 404]);
    expect((await remove(id, { confirmName: name })).statusCode).toBe(404);
    expect((await remove('none')).statusCode).toBe(404);
    expect(
      await c.k.db.auditLog.count({ where: { organizationId: id, action: 'client.delete' } }),
    ).toBe(1);
  });

  it('is for the platform owner only', async () => {
    const a = await clinic('Епсилон');
    await c.stepUp('manager');
    expect((await remove(a.id, {}, 'manager')).statusCode).toBe(403);
    expect((await remove(a.id, {}, null)).statusCode).toBe(401);
    const cabinet = await c.k.app.inject({
      method: 'POST',
      url: `/api/platform/clients/${a.id}/delete`,
      headers: { origin: CLIENT_ORIGIN, cookie: `${SESSION_COOKIE}=${a.cookie}` },
      payload: { confirmName: await nameOf(a.id), reason: 'r' },
    });
    expect([401, 403]).toContain(cabinet.statusCode);
    expect((await me(a.cookie)).statusCode).toBe(200);
  });
});
