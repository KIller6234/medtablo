// "Sign in as the client" (ADR 0019, А1): ticket, exchange, the 30-minute session, its journal and
// how it ends. The forbidden actions and the route table are in impersonation.routes.test.ts.
import { createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { forOrganization, NOOP_HOOKS } from '../tenant.js';
import { changeRole, setPassword, transferOwnership } from '../users/service.js';
import { resetPasswordByLogin } from '../users/reset-password.js';
import { hashPassword } from './passwords.js';
import { makeClientsKit } from '../platform/clients/test-support.js';
import { errCode } from '../platform/test-kit.js';
import { makeSupportKit, type Clinic, type SupportKit } from './impersonation-kit.js';

const MIN = 60_000;
const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');

let s: SupportKit;
let clinic: Clinic;
beforeAll(async () => {
  s = await makeSupportKit('imp');
  clinic = await s.clinic();
}, 600_000);
afterAll(async () => {
  await s.close();
});

const k = () => s.ck.k;
const journal = (organizationId: string, action: string) =>
  k().db.auditLog.findMany({ where: { organizationId, action }, orderBy: { createdAt: 'asc' } });
const sessionsOf = (userId: string) => k().db.session.findMany({ where: { userId } });

describe('issuing a ticket', () => {
  it('answers with a relative cabinet path and stores only the hash, valid for 60 seconds', async () => {
    const res = await s.issue('owner', clinic.id, 'заявка 4711');
    expect(res.statusCode).toBe(200);
    const { url } = res.json() as { url: string };
    expect(url).toMatch(/^\/organization\/impersonate#ticket=[\w-]{40,}$/);
    const token = s.ticketOf(res);
    const row = await k().db.impersonationTicket.findUniqueOrThrow({
      where: { tokenHash: sha256(token) },
    });
    expect(row).toMatchObject({ platformUserId: s.staff.owner.id, organizationId: clinic.id });
    expect(row.usedAt).toBeNull();
    expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBe(60_000);
    expect(JSON.stringify(row)).not.toContain(token);

    const [audit] = (await journal(clinic.id, 'platform.impersonation.ticket_issued')).slice(-1);
    expect(audit).toMatchObject({
      actorType: 'platform',
      actor: s.staff.owner.email,
      reason: 'заявка 4711',
      organizationId: clinic.id,
    });
    expect(JSON.stringify(audit)).not.toContain(token);
  });

  it('without CABINET_ORIGIN the path is relative; with it the url is absolute on that origin only', async () => {
    const rel = (await s.issue('owner', clinic.id)).json() as { url: string };
    expect(rel.url.startsWith('/organization/impersonate#ticket=')).toBe(true);
    for (const origin of ['https://cabinet-a.example.org', 'https://cabinet-b.example.org']) {
      const ck = await makeClientsKit('cabo', undefined, { CABINET_ORIGIN: origin });
      try {
        const id = await ck.client();
        await ck.k.db.user.create({
          data: {
            organizationId: id,
            login: `cabo-owner-${randomBytes(4).toString('hex')}`,
            name: 'owner',
            role: 'owner',
            passwordHash: 'argon-hash-never-returned',
          },
        });
        await ck.stepUp('owner');
        const res = await ck.as('owner')('POST', `/clients/${id}/impersonate`, {
          reason: 'origin',
        });
        expect([res.statusCode, res.body]).toEqual([200, expect.any(String)]);
        const { url } = res.json() as { url: string };
        expect(url).toMatch(
          new RegExp(
            `^${origin.replaceAll('.', '\\.')}/organization/impersonate#ticket=[\\w-]{40,}$`,
          ),
        );
      } finally {
        await ck.close();
      }
    }
  });

  it('expired tickets are swept by the platform purge job, not on every issue', async () => {
    const old = await k().db.impersonationTicket.create({
      data: {
        tokenHash: sha256(`old-${randomBytes(8).toString('hex')}`),
        platformUserId: s.staff.owner.id,
        organizationId: clinic.id,
        createdAt: new Date(k().now() - 3 * MIN),
        expiresAt: new Date(k().now() - 2 * MIN),
      },
    });
    await s.issue('owner', clinic.id);
    expect(await k().db.impersonationTicket.findUnique({ where: { id: old.id } })).not.toBeNull();
    await k().app.platformAuth.purgeExpired();
    expect(await k().db.impersonationTicket.findUnique({ where: { id: old.id } })).toBeNull();
  });

  it('refuses staff without the permission (403) and issues nothing', async () => {
    const before = await k().db.impersonationTicket.count({
      where: { platformUserId: s.staff.manager.id },
    });
    const res = await s.issue('manager', clinic.id);
    expect(res.statusCode).toBe(403);
    expect(errCode(res)).toBe('impersonation_not_allowed');
    expect(
      await k().db.impersonationTicket.count({ where: { platformUserId: s.staff.manager.id } }),
    ).toBe(before);
  });

  it('needs a reason, a platform session and a known, live client with an owner', async () => {
    const bare = await s.platform('owner', 'POST', `/clients/${clinic.id}/impersonate`, {});
    expect(bare.statusCode).toBe(400);
    const anon = await k().app.inject({
      method: 'POST',
      url: `/api/platform/clients/${clinic.id}/impersonate`,
      headers: { origin: 'https://super.example.org' },
      payload: { reason: 'x' },
    });
    expect(anon.statusCode).toBe(401);
    expect((await s.issue('owner', 'no-such-client')).statusCode).toBe(404);

    const ownerless = await s.clinic({ owner: false });
    // The only user is an administrator: no owner.
    await k().db.user.updateMany({
      where: { organizationId: ownerless.id },
      data: { role: 'admin' },
    });
    const res = await s.issue('owner', ownerless.id);
    expect([res.statusCode, errCode(res)]).toEqual([409, 'no_owner']);

    const gone = await s.clinic();
    await k().db.organization.update({ where: { id: gone.id }, data: { deletedAt: new Date() } });
    const closed = await s.issue('owner', gone.id);
    expect([closed.statusCode, errCode(closed)]).toEqual([409, 'client_closed']);
  });

  it('is not reachable with a client session (it is a platform route)', async () => {
    const cookie = await s.plainSession(clinic.owner.id, clinic.id);
    const res = await k().app.inject({
      method: 'POST',
      url: `/api/platform/clients/${clinic.id}/impersonate`,
      headers: { origin: 'https://super.example.org', cookie },
      payload: { reason: 'x' },
    });
    expect(res.statusCode).toBe(401);
  });
});

describe('exchanging a ticket', () => {
  it('opens a 30-minute session of the owner, journals it, and the platform session stays', async () => {
    const cookie = await s.enter(clinic.id);
    expect(cookie).toMatch(/^medtablo_cabinet=/);
    const row = (await sessionsOf(clinic.owner.id)).find((x) => x.impersonatedBy !== null);
    expect(row).toMatchObject({ organizationId: clinic.id, impersonatedBy: s.staff.owner.id });
    expect(row!.expiresAt.getTime()).toBe(k().now() + 30 * MIN);

    const me = await s.client(cookie, 'GET', '/api/auth/me');
    expect(me.statusCode).toBe(200);
    expect(me.json()).toMatchObject({
      user: { id: clinic.owner.id, role: 'owner' },
      impersonation: {
        organizationName: clinic.name,
        by: s.staff.owner.email,
        expiresAt: new Date(k().now() + 30 * MIN).toISOString(),
      },
    });

    const [start] = await journal(clinic.id, 'impersonation.start');
    expect(start).toMatchObject({
      actorType: 'platform',
      actor: s.staff.owner.email,
      userId: s.staff.owner.id,
      impersonatedBy: s.staff.owner.id,
      organizationId: clinic.id,
    });
    expect((await s.platform('owner', 'GET', '/auth/me')).statusCode).toBe(200);
    await s.client(cookie, 'POST', '/api/auth/impersonation/end');
  });

  it('sets the ordinary cabinet cookie (HttpOnly, Strict, 30 minutes)', async () => {
    const res = await s.exchange(s.ticketOf(await s.issue('owner', clinic.id)));
    expect(res.json()).toEqual({ ok: true });
    const header = ([] as string[]).concat(res.headers['set-cookie'] ?? []).join(';');
    expect(header).toMatch(/medtablo_cabinet=/);
    expect(header).toMatch(/HttpOnly/i);
    expect(header).toMatch(/SameSite=Strict/i);
    expect(header).toMatch(/Max-Age=1800/i);
  });

  it('a regular session says impersonation: null', async () => {
    const cookie = await s.plainSession(clinic.admin.id, clinic.id);
    const me = await s.client(cookie, 'GET', '/api/auth/me');
    expect(me.json()).toMatchObject({ impersonation: null });
  });

  it('a ticket works once; unknown, malformed and expired tickets all answer the same 401', async () => {
    const token = s.ticketOf(await s.issue('owner', clinic.id));
    expect((await s.exchange(token)).statusCode).toBe(200);
    const again = await s.exchange(token);
    const unknown = await s.exchange('x'.repeat(43));
    const old = s.ticketOf(await s.issue('owner', clinic.id));
    k().advance(61_000);
    const expired = await s.exchange(old);
    for (const res of [again, unknown, expired]) {
      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual(unknown.json());
      expect(errCode(res)).toBe('invalid_ticket');
      expect(res.headers['set-cookie']).toBeUndefined();
    }
  });

  it('two parallel exchanges of one ticket: one session, one 401', async () => {
    const other = await s.clinic();
    const token = s.ticketOf(await s.issue('owner', other.id));
    const results = await Promise.all([s.exchange(token), s.exchange(token), s.exchange(token)]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 401, 401]);
    expect(await sessionsOf(other.owner.id)).toHaveLength(1);
    expect(await journal(other.id, 'impersonation.start')).toHaveLength(1);
  });

  it('a ticket of clinic A opens clinic A only', async () => {
    const a = await s.clinic();
    const b = await s.clinic();
    const cookie = await s.enter(a.id);
    const users = await s.client(cookie, 'GET', '/api/users');
    const logins = (users.json() as { items: { login: string }[] }).items.map((u) => u.login);
    expect(logins).toContain(a.owner.login);
    expect(logins).not.toContain(b.owner.login);
    expect(await sessionsOf(b.owner.id)).toHaveLength(0);
  });

  it('is refused when the staff lost the permission or was disabled after the ticket', async () => {
    const grant = await s.platform('owner', 'PATCH', `/users/${s.staff.manager.id}/impersonation`, {
      canImpersonate: true,
      reason: 'на час відпустки',
    });
    expect(grant.statusCode).toBe(200);
    const token = s.ticketOf(await s.issue('manager', clinic.id));
    await k().db.platformUser.update({
      where: { id: s.staff.manager.id },
      data: { canImpersonate: false },
    });
    expect((await s.exchange(token)).statusCode).toBe(401);
    await k().db.platformUser.update({
      where: { id: s.staff.manager.id },
      data: { canImpersonate: true },
    });
    const second = s.ticketOf(await s.issue('manager', clinic.id));
    await k().db.platformUser.update({
      where: { id: s.staff.manager.id },
      data: { disabledAt: new Date() },
    });
    expect((await s.exchange(second)).statusCode).toBe(401);
    await k().db.platformUser.update({
      where: { id: s.staff.manager.id },
      data: { disabledAt: null, canImpersonate: false },
    });
  });

  it('is refused when the clinic lost its owner or was removed meanwhile', async () => {
    const c = await s.clinic();
    const token = s.ticketOf(await s.issue('owner', c.id));
    await k().db.user.update({ where: { id: c.owner.id }, data: { role: 'admin' } });
    expect((await s.exchange(token)).statusCode).toBe(401);
    expect(await sessionsOf(c.owner.id)).toHaveLength(0);
  });

  it('applies the cabinet Origin check', async () => {
    const token = s.ticketOf(await s.issue('owner', clinic.id));
    const res = await k().app.inject({
      method: 'POST',
      url: '/api/auth/impersonation/exchange',
      headers: { origin: 'https://evil.example.org' },
      payload: { ticket: token },
    });
    expect(res.statusCode).toBe(403);
    expect(
      await k().db.impersonationTicket.count({ where: { tokenHash: sha256(token), usedAt: null } }),
    ).toBe(1);
  });
});

describe('the session lifetime', () => {
  it('ends after exactly 30 minutes, whatever the activity, and journals the end once', async () => {
    const c = await s.clinic();
    const cookie = await s.enter(c.id);
    const [created] = await sessionsOf(c.owner.id);
    k().advance(20 * MIN);
    const busy = await s.client(cookie, 'GET', '/api/floors');
    expect(busy.statusCode).toBe(200);
    expect(busy.headers['set-cookie']).toBeUndefined();
    const [after] = await sessionsOf(c.owner.id);
    expect(after!.expiresAt).toEqual(created!.expiresAt);

    k().advance(10 * MIN - 1);
    expect((await s.client(cookie, 'GET', '/api/floors')).statusCode).toBe(200);
    k().advance(1);
    for (let i = 0; i < 3; i += 1) {
      expect((await s.client(cookie, 'GET', '/api/floors')).statusCode).toBe(401);
    }
    expect(await sessionsOf(c.owner.id)).toHaveLength(0);
    const ends = await journal(c.id, 'impersonation.end');
    expect(ends).toHaveLength(1);
    expect(ends[0]).toMatchObject({
      actorType: 'platform',
      impersonatedBy: s.staff.owner.id,
      after: { endedBy: 'expired' },
    });
  });

  it('the sweep journals the end of sessions nobody came back to', async () => {
    const c = await s.clinic();
    await s.enter(c.id);
    k().advance(31 * MIN);
    await k().app.authService.purgeExpired();
    expect(await sessionsOf(c.owner.id)).toHaveLength(0);
    expect(await journal(c.id, 'impersonation.end')).toHaveLength(1);
  });
});

describe('ending it', () => {
  it('POST /api/auth/impersonation/end closes the session, clears the cookie, journals it', async () => {
    const c = await s.clinic();
    const cookie = await s.enter(c.id);
    const res = await s.client(cookie, 'POST', '/api/auth/impersonation/end');
    expect(res.statusCode).toBe(204);
    expect(([] as string[]).concat(res.headers['set-cookie'] ?? []).join(';')).toMatch(
      /medtablo_cabinet=;/,
    );
    expect(await sessionsOf(c.owner.id)).toHaveLength(0);
    expect((await s.client(cookie, 'GET', '/api/auth/me')).statusCode).toBe(401);
    const [end] = await journal(c.id, 'impersonation.end');
    expect(end).toMatchObject({ actorType: 'platform', after: { endedBy: 'staff' } });
  });

  it('refuses an ordinary session (400) and leaves it alone', async () => {
    const cookie = await s.plainSession(clinic.admin.id, clinic.id);
    const res = await s.client(cookie, 'POST', '/api/auth/impersonation/end');
    expect([res.statusCode, errCode(res)]).toEqual([400, 'not_impersonation']);
    expect((await s.client(cookie, 'GET', '/api/auth/me')).statusCode).toBe(200);
    expect((await s.client('', 'POST', '/api/auth/impersonation/end')).statusCode).toBe(401);
  });

  it('logging out of a support session is an end, not a sign-out of the owner', async () => {
    const c = await s.clinic();
    const cookie = await s.enter(c.id);
    const res = await s.client(cookie, 'POST', '/api/auth/logout');
    expect(res.statusCode).toBe(204);
    expect(await journal(c.id, 'impersonation.end')).toHaveLength(1);
    expect(await journal(c.id, 'logout')).toHaveLength(0);
  });
});

describe('what the support session leaves in the journal', () => {
  it('writes a row for every change, as the platform support, without address or e-mail', async () => {
    const c = await s.clinic();
    const cookie = await s.enter(c.id);
    const made = await s.client(cookie, 'POST', '/api/floors', { number: 7, name: 'Сьомий' });
    expect(made.statusCode).toBe(201);
    const [row] = await k().db.auditLog.findMany({
      where: { organizationId: c.id, entity: 'floor' },
    });
    expect(row).toMatchObject({
      actorType: 'client',
      actor: 'Підтримка платформи',
      userId: null,
      ip: null,
      impersonatedBy: s.staff.owner.id,
      action: 'create',
    });

    // The clinic's administrator sees it in the journal, with no trace of the staff member.
    const adminCookie = await s.plainSession(c.admin.id, c.id);
    const list = await s.client(adminCookie, 'GET', '/api/audit');
    const body = list.body;
    expect(body).not.toContain(s.staff.owner.email);
    expect(body).not.toContain(s.staff.owner.id);
    const items = (list.json() as { items: Record<string, unknown>[] }).items;
    const seen = items.find((i) => i.entity === 'floor');
    expect(seen).toMatchObject({ actor: 'Підтримка платформи', ip: null, support: true });
    expect(seen).not.toHaveProperty('impersonatedBy');

    // The platform journal shows who it really was.
    const platform = await s.platform('owner', 'GET', `/journal?client=${c.id}`);
    expect(platform.body).toContain(s.staff.owner.email);
  });

  it('a change by the clinic itself is unchanged: its login and address, no support flag', async () => {
    const c = await s.clinic();
    const cookie = await s.plainSession(c.admin.id, c.id);
    await s.client(cookie, 'POST', '/api/floors', { number: 3, name: 'Третій' });
    const list = await s.client(cookie, 'GET', '/api/audit');
    const seen = (list.json() as { items: Record<string, unknown>[] }).items.find(
      (i) => i.entity === 'floor',
    );
    expect(seen).toMatchObject({ actor: c.admin.login, support: false });
  });
});

describe('who may impersonate', () => {
  it('the platform /auth/me tells the console whether to offer the button', async () => {
    const own = await s.platform('owner', 'GET', '/auth/me');
    expect(own.json()).toMatchObject({ user: { canImpersonate: true } });
    const man = await s.platform('manager', 'GET', '/auth/me');
    expect(man.json()).toMatchObject({ user: { canImpersonate: false } });
  });

  it('only the platform owner grants the permission, with a reason, and it is journalled', async () => {
    const path = `/users/${s.staff.manager.id}/impersonation`;
    expect(
      (await s.platform('manager', 'PATCH', path, { canImpersonate: true, reason: 'x' }))
        .statusCode,
    ).toBe(403);
    expect((await s.platform('owner', 'PATCH', path, { canImpersonate: true })).statusCode).toBe(
      400,
    );
    expect(
      (
        await s.platform('owner', 'PATCH', '/users/nobody/impersonation', {
          canImpersonate: true,
          reason: 'x',
        })
      ).statusCode,
    ).toBe(404);
    const ok = await s.platform('owner', 'PATCH', path, {
      canImpersonate: true,
      reason: 'відпустка',
    });
    expect(ok.statusCode).toBe(200);
    expect((await s.issue('manager', clinic.id)).statusCode).toBe(200);
    const [audit] = await k().db.auditLog.findMany({
      where: { entityId: s.staff.manager.id, action: 'platform_user.impersonation' },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit).toMatchObject({
      actorType: 'platform',
      actor: s.staff.owner.email,
      reason: 'відпустка',
      before: { canImpersonate: false },
      after: { canImpersonate: true },
    });
  });

  it('taking it away ends the open support sessions and the pending tickets at once', async () => {
    const c = await s.clinic();
    const path = `/users/${s.staff.manager.id}/impersonation`;
    await s.platform('owner', 'PATCH', path, { canImpersonate: true, reason: 'на день' });
    const cookie = await s.enter(c.id, 'manager');
    const pending = await s.issue('manager', c.id);
    expect((await s.client(cookie, 'GET', '/api/auth/me')).statusCode).toBe(200);
    const off = await s.platform('owner', 'PATCH', path, {
      canImpersonate: false,
      reason: 'кінець',
    });
    expect(off.statusCode).toBe(200);
    expect(await sessionsOf(c.owner.id)).toHaveLength(0);
    expect((await s.client(cookie, 'GET', '/api/auth/me')).statusCode).toBe(401);
    expect((await s.exchange(s.ticketOf(pending))).statusCode).toBe(401);
    expect((await s.issue('manager', c.id)).statusCode).toBe(403);
    expect(await journal(c.id, 'impersonation.end')).toHaveLength(1);
  });

  it('a platform owner may always impersonate: the flag cannot be taken from them', async () => {
    const res = await s.platform('owner', 'PATCH', `/users/${s.staff.owner.id}/impersonation`, {
      canImpersonate: false,
      reason: 'x',
    });
    expect([res.statusCode, errCode(res)]).toEqual([409, 'owner_always_may']);
  });

  it('a disabled or demoted staff member loses an open session on its next request', async () => {
    const c = await s.clinic();
    await s.platform('owner', 'PATCH', `/users/${s.staff.manager.id}/impersonation`, {
      canImpersonate: true,
      reason: 'x',
    });
    const cookie = await s.enter(c.id, 'manager');
    await k().db.platformUser.update({
      where: { id: s.staff.manager.id },
      data: { disabledAt: new Date() },
    });
    expect((await s.client(cookie, 'GET', '/api/auth/me')).statusCode).toBe(401);
    expect(await sessionsOf(c.owner.id)).toHaveLength(0);
    await k().db.platformUser.update({
      where: { id: s.staff.manager.id },
      data: { disabledAt: null, canImpersonate: false },
    });
  });
});

describe('a support session destroyed as a side effect is journalled as ended (revoked)', () => {
  const endsOf = (organizationId: string) =>
    k().db.auditLog.findMany({ where: { organizationId, action: 'impersonation.end' } });
  const expectRevoked = async (c: Clinic, cookie: string) => {
    const ends = await endsOf(c.id);
    expect(ends).toHaveLength(1);
    expect(ends[0]).toMatchObject({
      impersonatedBy: s.staff.owner.id,
      after: { endedBy: 'revoked' },
    });
    expect((await s.client(cookie, 'GET', '/api/auth/me')).statusCode).toBe(401);
    expect((await sessionsOf(c.owner.id)).filter((x) => x.impersonatedBy !== null)).toEqual([]);
  };

  it('the platform appoints another owner', async () => {
    const c = await s.clinic();
    const cookie = await s.enter(c.id);
    const res = await s.platform('owner', 'POST', `/clients/${c.id}/owner`, {
      userId: c.admin.id,
      reason: 'new owner',
    });
    expect(res.statusCode).toBe(200);
    await expectRevoked(c, cookie);
  });

  it('the owner changes the own password', async () => {
    const c = await s.clinic();
    await k().db.user.update({
      where: { id: c.owner.id },
      data: { passwordHash: await hashPassword('the old owner password') },
    });
    const cookie = await s.enter(c.id);
    const plain = await s.plainSession(c.owner.id, c.id);
    const res = await s.client(plain, 'POST', '/api/account/password', {
      currentPassword: 'the old owner password',
      newPassword: 'the new owner password 1',
    });
    expect(res.statusCode).toBe(204);
    await expectRevoked(c, cookie);
  });

  it('the server CLI resets the owner password', async () => {
    const c = await s.clinic();
    const cookie = await s.enter(c.id);
    await resetPasswordByLogin(k().db, c.owner.login, 'a password from the server CLI');
    await expectRevoked(c, cookie);
  });

  it('the bulk deletes of the user service leave support sessions to those who journal them', async () => {
    const c = await s.clinic();
    const scoped = forOrganization(k().db, c.id, NOOP_HOOKS);
    const support = async (userId: string) =>
      k().db.session.create({
        data: {
          organizationId: c.id,
          userId,
          impersonatedBy: s.staff.owner.id,
          tokenHash: randomBytes(32).toString('hex'),
          expiresAt: new Date(Date.now() + 30 * MIN),
        },
      });
    const row = await support(c.admin.id);
    await changeRole(scoped, c.admin.id, 'editor');
    await k().db.user.update({ where: { id: c.admin.id }, data: { role: 'admin' } });
    await transferOwnership(scoped, c.owner.id, c.admin.id);
    await setPassword(scoped, c.owner.id, 'another long password 12', { allowOwner: true });
    expect(await k().db.session.findUnique({ where: { id: row.id } })).not.toBeNull();
  });
});

describe('the rate limit of the exchange', () => {
  it('stops guessing: the eleventh try in a minute is 429', async () => {
    const limited = await makeSupportKit('impl', { defaultLimits: true });
    try {
      const codes: number[] = [];
      for (let i = 0; i < 11; i += 1) codes.push((await limited.exchange(`guess-${i}`)).statusCode);
      expect(codes.slice(0, 10).every((c) => c === 401)).toBe(true);
      expect(codes[10]).toBe(429);
    } finally {
      await limited.close();
    }
  });
});
