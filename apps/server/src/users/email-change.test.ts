// Who may change the address "forgot password" writes to (ADR 0022): a reset mail must not be
// redirectable by a colleague.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { hashToken } from '../auth/token.js';
import { errCode, makeKit, ORIGIN, type Kit } from '../screens/test-kit.js';

const PASSWORD = 'correct horse battery staple';
let k: Kit;
let ownerCookie = '';

const put = (cookie: string, id: string, payload: object) =>
  k.app.inject({
    method: 'PUT',
    url: `/api/users/${id}/email`,
    payload,
    headers: { origin: ORIGIN, cookie },
  });
const idOf = async (login: string) => (await k.db.user.findUniqueOrThrow({ where: { login } })).id;
async function signIn(login: string) {
  const res = await k.app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { login, password: PASSWORD },
    headers: { origin: ORIGIN },
  });
  return ([] as string[]).concat(res.headers['set-cookie'] as string[])[0]!.split(';')[0]!;
}
const cookieOf = (who: string) => signIn(`ema-${who}`);

beforeAll(async () => {
  k = await makeKit({
    prefix: 'ema',
    app: { passwordRateLimit: { max: 1000, windowMs: 60_000 }, mail: { resetMinMs: 0 } },
  });
  const hash = (await k.db.user.findUniqueOrThrow({ where: { login: 'ema-admin' } })).passwordHash;
  await k.db.user.create({
    data: { organizationId: k.ids.org, login: 'ema-boss', passwordHash: hash, role: 'owner' },
  });
  ownerCookie = await signIn('ema-boss');
}, 600_000);
beforeEach(async () => {
  await k.db.user.updateMany({ where: { organizationId: k.ids.org }, data: { email: null } });
  await k.db.passwordResetToken.deleteMany({ where: { organizationId: k.ids.org } });
});
afterAll(async () => {
  await k.db.user.deleteMany({ where: { login: 'ema-boss' } });
  await k.close();
});

describe('PUT /api/users/:id/email', () => {
  it("an administrator cannot change a colleague's address, whatever the role", async () => {
    const admin = await cookieOf('admin');
    for (const who of ['admin2', 'editor', 'viewer', 'boss']) {
      const res = await put(admin, await idOf(`ema-${who}`), { email: 'x@evil.org' });
      expect([res.statusCode, errCode(res)], who).toEqual([403, 'forbidden']);
    }
    expect(await k.db.user.count({ where: { email: 'x@evil.org' } })).toBe(0);
  });

  it('the own address needs the current password', async () => {
    const admin = await cookieOf('admin');
    const id = await idOf('ema-admin');
    for (const payload of [
      { email: 'me@example.org' },
      { email: 'me@example.org', currentPassword: 'wrong password here' },
    ]) {
      const res = await put(admin, id, payload);
      expect([res.statusCode, errCode(res)]).toEqual([403, 'wrong_password']);
    }
    const ok = await put(admin, id, { email: 'Me@Example.org', currentPassword: PASSWORD });
    expect(ok.statusCode, ok.body).toBe(200);
    expect((ok.json() as { email: string }).email).toBe('me@example.org');
  });

  it("the owner changes the own address (with the password) and a colleague's", async () => {
    const own = await put(ownerCookie, await idOf('ema-boss'), {
      email: 'boss@example.org',
      currentPassword: PASSWORD,
    });
    expect(own.statusCode, own.body).toBe(200);
    expect(
      (await put(ownerCookie, await idOf('ema-boss'), { email: 'b2@example.org' })).statusCode,
    ).toBe(403);
    const other = await put(ownerCookie, await idOf('ema-viewer'), { email: 'v@example.org' });
    expect(other.statusCode, other.body).toBe(200);
    expect((await put(ownerCookie, await idOf('ema-viewer'), { email: null })).statusCode).toBe(
      200,
    );
  });

  it('a changed address kills the unused reset links and the sessions of that user', async () => {
    const id = await idOf('ema-viewer');
    await k.db.user.update({ where: { id }, data: { email: 'old@example.org' } });
    await cookieOf('viewer');
    await k.db.passwordResetToken.create({
      data: {
        organizationId: k.ids.org,
        userId: id,
        tokenHash: hashToken('t'.repeat(43)),
        expiresAt: new Date(Date.now() + 3_600_000),
      },
    });
    expect(await k.db.session.count({ where: { userId: id } })).toBeGreaterThan(0);

    // The same address changes nothing.
    await put(ownerCookie, id, { email: 'old@example.org' });
    expect(await k.db.passwordResetToken.count({ where: { userId: id } })).toBe(1);
    expect(await k.db.session.count({ where: { userId: id } })).toBeGreaterThan(0);

    expect((await put(ownerCookie, id, { email: 'new@example.org' })).statusCode).toBe(200);
    expect(await k.db.passwordResetToken.count({ where: { userId: id } })).toBe(0);
    expect(await k.db.session.count({ where: { userId: id } })).toBe(0);
  });

  it('a user of another clinic does not exist, and an editor has no access', async () => {
    const owner = ownerCookie;
    expect((await put(owner, await idOf('ema-other'), { email: 'x@example.org' })).statusCode).toBe(
      404,
    );
    expect(
      (
        await put(await cookieOf('editor'), await idOf('ema-editor'), {
          email: 'x@example.org',
          currentPassword: PASSWORD,
        })
      ).statusCode,
    ).toBe(403);
  });

  it('journals the change with a masked address only', async () => {
    await put(ownerCookie, await idOf('ema-viewer'), { email: 'private.person@example.org' });
    await k.app.auditIdle();
    const rows = await k.db.auditLog.findMany({
      where: { organizationId: k.ids.org, action: 'email_change' },
    });
    expect(rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows)).not.toContain('private.person');
    expect(JSON.stringify(rows)).toContain('p***@example.org');
  });
});

describe('guessing the password through the e-mail form', () => {
  it('counts failures like a sign-in, locks the account and then stops saying "wrong"', async () => {
    const cookie = await cookieOf('admin2');
    const id = await idOf('ema-admin2');
    const codes: string[] = [];
    for (let i = 0; i < 7; i++) {
      const res = await put(cookie, id, {
        email: 'g@example.org',
        currentPassword: `guess-${i}-xxxxxx`,
      });
      codes.push(`${res.statusCode}:${errCode(res)}`);
    }
    expect(codes.slice(0, 4).every((c) => c === '403:wrong_password')).toBe(true);
    const tail = codes.slice(-2);
    expect(tail.every((c) => c === tail[0])).toBe(true);
    expect(tail[0]).not.toBe('403:wrong_password');
    // Even the right password is refused while locked.
    const right = await put(cookie, id, { email: 'g@example.org', currentPassword: PASSWORD });
    expect(right.statusCode).not.toBe(200);
    expect(await k.db.user.count({ where: { id, email: 'g@example.org' } })).toBe(0);
    await k.app.auditIdle();
    const actions = (
      await k.db.auditLog.findMany({ where: { organizationId: k.ids.org, userId: id } })
    ).map((r) => r.action);
    expect(actions).toContain('email_change_failed');
    expect(actions).toContain('email_change_locked');
    await k.db.user.update({ where: { id }, data: { failedAttempts: 0, lockedUntil: null } });
  });

  it('a right password resets the counter', async () => {
    const cookie = await cookieOf('admin');
    const id = await idOf('ema-admin');
    for (let i = 0; i < 3; i++) {
      await put(cookie, id, { email: 'e@example.org', currentPassword: 'wrong-password-1' });
    }
    expect(
      (await put(cookie, id, { email: 'e@example.org', currentPassword: PASSWORD })).statusCode,
    ).toBe(200);
    expect((await k.db.user.findUniqueOrThrow({ where: { id } })).failedAttempts).toBe(0);
  });
});
