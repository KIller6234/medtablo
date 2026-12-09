// Contracts of the "awaiting setup" marker (ADR 0023): such an account cannot sign in, cannot be
// reset, a disabled one loses its link, and nothing leaks the marker.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { purgeAuditLog } from '../../../../../tests/support/purge-platform-audit.js';
import { disablePlatformUser, resetPlatformUser } from '../recover-user.js';
import { errCode, makePlatformKit, PASSWORD, type PlatformKit } from '../test-kit.js';
import { issueSuperadminSetup } from './issue.js';
import { hashSetupToken, SETUP_PENDING_MARKER, SETUP_TOKEN_TTL_MS } from './pending.js';

let kit: PlatformKit;
let n = 0;
beforeAll(async () => {
  kit = await makePlatformKit({ prefix: 'setuppend' });
});
afterAll(async () => {
  await purgeAuditLog(kit.db, [], ['server-cli']);
  await kit.close();
});

async function pending() {
  n += 1;
  const email = kit.email(`p${n}`);
  const issued = await issueSuperadminSetup(kit.db, { email, force: true }, kit.now);
  return { email, token: issued.token };
}

describe('an account awaiting the setup', () => {
  it('cannot sign in, whatever is typed, and gets no session', async () => {
    const { email } = await pending();
    const user = await kit.db.platformUser.findUniqueOrThrow({ where: { email } });
    for (const password of [SETUP_PENDING_MARKER, PASSWORD, '']) {
      const res = await kit.login({ email, password: password || 'x', code: '123456' });
      expect(res.statusCode).toBe(401);
      expect(errCode(res)).toBe('invalid_credentials');
      expect(res.body).not.toContain(SETUP_PENDING_MARKER);
    }
    expect(await kit.db.platformSession.count({ where: { userId: user.id } })).toBe(0);
  });

  it('is refused by reset-user with a pointer to create-superadmin --force', async () => {
    const { email } = await pending();
    await expect(
      resetPlatformUser(kit.db, 'platform-key-secret-platform-key-secret-1', {
        email,
        password: 'a long enough password',
      }),
    ).rejects.toThrow(/create-superadmin/);
    const row = await kit.db.platformUser.findUniqueOrThrow({ where: { email } });
    expect(row.passwordHash).toBe(SETUP_PENDING_MARKER);
    expect(row.disabledAt).not.toBeNull();
  });

  it('disable-user burns its open links, so the link cannot enable it again', async () => {
    const { email, token } = await pending();
    await disablePlatformUser(kit.db, email);
    const row = await kit.db.platformSetupToken.findUniqueOrThrow({
      where: { tokenHash: hashSetupToken(token) },
    });
    expect(row.usedAt).not.toBeNull();
    const res = await kit.app.inject({
      method: 'GET',
      url: '/api/platform/auth/setup',
      headers: { 'x-setup-token': token },
    });
    expect(errCode(res)).toBe('invalid_setup_link');
  });

  it('is never shown by /auth/me (anonymous 401, an active user without secrets)', async () => {
    const anon = await kit.app.inject({ method: 'GET', url: '/api/platform/auth/me' });
    expect(anon.statusCode).toBe(401);
    const user = await kit.user('active');
    const cookie = await kit.session(user);
    const me = await kit.app.inject({
      method: 'GET',
      url: '/api/platform/auth/me',
      headers: { cookie },
    });
    expect(me.statusCode).toBe(200);
    for (const part of ['passwordHash', 'totpSecretEnc', SETUP_PENDING_MARKER]) {
      expect(me.body).not.toContain(part);
    }
  });
});

describe('purgeExpired', () => {
  it('removes lapsed setup links and keeps the open ones', async () => {
    const old = await pending();
    kit.advance(SETUP_TOKEN_TTL_MS + 1000);
    const fresh = await pending();
    await kit.app.platformAuth.purgeExpired();
    const left = await kit.db.platformSetupToken.findMany({
      where: { tokenHash: { in: [old.token, fresh.token].map(hashSetupToken) } },
    });
    expect(left.map((r) => r.tokenHash)).toEqual([hashSetupToken(fresh.token)]);
  });
});
