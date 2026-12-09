// A1-6 and A1-9 of the support-session audit: the clinic sees that a visit happened (also a
// read-only one), and deleting a user leaves no dangling support session, token or invitation.
import { createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { forOrganization, NOOP_HOOKS } from '../tenant.js';
import { resetPasswordByLogin } from '../users/reset-password.js';
import { deleteUser } from '../users/service.js';
import { makeSupportKit, type SupportKit } from './impersonation-kit.js';

const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
const MIN = 60_000;

let s: SupportKit;
beforeAll(async () => {
  s = await makeSupportKit('impv');
}, 600_000);
afterAll(async () => {
  await s.close();
});

const k = () => s.ck.k;
interface Row {
  action: string;
  actor: string;
  ip: string | null;
  support: boolean;
  details: unknown;
}
const cabinetJournal = async (clinicId: string, adminId: string): Promise<Row[]> => {
  const cookie = await s.plainSession(adminId, clinicId);
  const res = await s.client(cookie, 'GET', '/api/audit?limit=100');
  expect(res.statusCode, res.body).toBe(200);
  return (res.json() as { items: Row[] }).items;
};

describe('A1-6: the clinic sees the support visits', () => {
  it('shows the start and the end of a read-only visit, without the staff name or address', async () => {
    const c = await s.clinic();
    const cookie = await s.enter(c.id);
    expect((await s.client(cookie, 'GET', '/api/auth/me')).statusCode).toBe(200);
    expect((await s.client(cookie, 'POST', '/api/auth/impersonation/end')).statusCode).toBe(204);
    const rows = (await cabinetJournal(c.id, c.admin.id)).filter((r) =>
      r.action.startsWith('support.session_'),
    );
    expect(rows.map((r) => r.action).sort()).toEqual([
      'support.session_end',
      'support.session_start',
    ]);
    for (const r of rows) {
      expect(r.actor).toBe('Підтримка платформи');
      expect(r.ip).toBeNull();
      const text = JSON.stringify(r);
      expect(text).not.toContain('staff-owner');
      expect(text).not.toContain('@');
    }
  });

  it('shows the end made by expiry or revocation as well, once per visit', async () => {
    const c = await s.clinic();
    const cookie = await s.enter(c.id);
    k().advance(31 * MIN);
    expect((await s.client(cookie, 'GET', '/api/auth/me')).statusCode).toBe(401);
    expect((await s.client(cookie, 'GET', '/api/auth/me')).statusCode).toBe(401);
    const actions = (await cabinetJournal(c.id, c.admin.id)).map((r) => r.action);
    expect(actions.filter((a) => a === 'support.session_start')).toHaveLength(1);
    expect(actions.filter((a) => a === 'support.session_end')).toHaveLength(1);
  });

  it('another clinic does not see them', async () => {
    const a = await s.clinic();
    const b = await s.clinic();
    await s.client(await s.enter(a.id), 'POST', '/api/auth/impersonation/end');
    const rows = await cabinetJournal(b.id, b.admin.id);
    expect(rows.some((r) => r.action.startsWith('support.session_'))).toBe(false);
  });
});

describe('A1-9: deleting a user', () => {
  const support = (c: { id: string }, userId: string) =>
    k().db.session.create({
      data: {
        organizationId: c.id,
        userId,
        impersonatedBy: s.staff.owner.id,
        tokenHash: randomBytes(32).toString('hex'),
        expiresAt: new Date(Date.now() + 30 * MIN),
      },
    });

  it('cascades the sessions (support one included), reset tokens and revokes the invitations', async () => {
    const c = await s.clinic();
    const victim = await k().db.user.create({
      data: {
        organizationId: c.id,
        login: `impv-victim-${randomBytes(3).toString('hex')}`,
        name: 'victim',
        role: 'editor',
        passwordHash: 'x',
      },
    });
    const plain = await s.plainSession(victim.id, c.id);
    expect(plain).toBeTruthy();
    const sup = await support(c, victim.id);
    await k().db.passwordResetToken.create({
      data: {
        organizationId: c.id,
        userId: victim.id,
        tokenHash: sha256(randomBytes(8).toString('hex')),
        expiresAt: new Date(Date.now() + 60 * MIN),
      },
    });
    const invitation = await k().db.invitation.create({
      data: {
        organizationId: c.id,
        email: 'invited@example.org',
        role: 'viewer',
        tokenHash: sha256(randomBytes(8).toString('hex')),
        expiresAt: new Date(Date.now() + 60 * MIN),
        invitedByUserId: victim.id,
      },
    });
    await deleteUser(forOrganization(k().db, c.id, NOOP_HOOKS), victim.id);
    expect(await k().db.user.findUnique({ where: { id: victim.id } })).toBeNull();
    expect(await k().db.session.findMany({ where: { userId: victim.id } })).toEqual([]);
    expect(await k().db.session.findUnique({ where: { id: sup.id } })).toBeNull();
    expect(await k().db.passwordResetToken.findMany({ where: { userId: victim.id } })).toEqual([]);
    const inv = await k().db.invitation.findUniqueOrThrow({ where: { id: invitation.id } });
    expect(inv.revokedAt).not.toBeNull();
  });

  it('refuses to delete the owner of a support session and leaves it untouched', async () => {
    const c = await s.clinic();
    const cookie = await s.enter(c.id);
    await expect(
      deleteUser(forOrganization(k().db, c.id, NOOP_HOOKS), c.owner.id),
    ).rejects.toMatchObject({ statusCode: 409 });
    expect((await s.client(cookie, 'GET', '/api/auth/me')).statusCode).toBe(200);
  });
});

describe('A1-7: the rate-limit bucket of a support session', () => {
  it('is its own: the staff does not use up the owner quota, nor the owner the staff one', async () => {
    const limited = await makeSupportKit('imprl', {
      apiRateLimit: { read: 6, write: 100, windowMs: 60_000 },
    });
    try {
      const c = await limited.clinic();
      const support = await limited.enter(c.id);
      const own = await limited.plainSession(c.owner.id, c.id);
      for (let i = 0; i < 6; i += 1) {
        expect((await limited.client(support, 'GET', '/api/floors')).statusCode).toBe(200);
      }
      expect((await limited.client(support, 'GET', '/api/floors')).statusCode).toBe(429);
      for (let i = 0; i < 6; i += 1) {
        expect((await limited.client(own, 'GET', '/api/floors')).statusCode).toBe(200);
      }
      expect((await limited.client(own, 'GET', '/api/floors')).statusCode).toBe(429);
    } finally {
      await limited.close();
    }
  });
});

describe('ending support sessions in bulk', () => {
  it('writes the clinic-visible end row for each, when the owner password is reset', async () => {
    const c = await s.clinic();
    await s.enter(c.id);
    await resetPasswordByLogin(k().db, c.owner.login, 'a password from the server CLI');
    const actions = (await cabinetJournal(c.id, c.admin.id)).map((r) => r.action);
    expect(actions.filter((a) => a === 'support.session_start')).toHaveLength(1);
    expect(actions.filter((a) => a === 'support.session_end')).toHaveLength(1);
  });
});
