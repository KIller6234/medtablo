// Confirmation of the e-mail of a user (R2.1, ADR 0028): the link, the one-time token, the resend
// limit and the REQUIRE_VERIFIED_EMAIL gate.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../config.js';
import { ConsoleTransport, type MailMessage } from '../mail/index.js';
import { errCode, makeKit, ORIGIN, type Kit } from '../screens/test-kit.js';

const PASSWORD = 'correct horse battery staple';
const HOUR = 3_600_000;
const CONFIRM = '/api/auth/email-verification/confirm';
const RESEND = '/api/account/email-verification/resend';
const OPEN = {
  loginRateLimit: { max: 1000, timeWindowMs: 60_000 },
  authRateLimit: { max: 1000, timeWindowMs: 60_000 },
  resetRateLimit: { max: 1000, timeWindowMs: 60_000 },
};
const sha = (v: string) => createHash('sha256').update(v).digest('hex');
const tokenOf = (text: string) => /#token=([A-Za-z0-9_-]+)/.exec(text)?.[1] ?? '';

/** One kit per flag value: the flag is read once from the configuration. */
const prefixes = new WeakMap<Kit, string>();
async function kit(prefix: string, flag: boolean, transport?: ConsoleTransport): Promise<Kit> {
  const made = await makeKit({
    prefix,
    app: {
      config: loadConfig({
        NODE_ENV: 'test',
        LOG_LEVEL: 'silent',
        CORS_ORIGINS: ORIGIN,
        QUEUE_ALLOW_LOCAL: 'true',
        ...(flag ? { REQUIRE_VERIFIED_EMAIL: 'true' } : {}),
      }),
      mail: { resetMinMs: 0, ...(transport ? { transport } : {}) },
      auth: OPEN,
      passwordRateLimit: { max: 1000, windowMs: 60_000 },
    },
  });
  prefixes.set(made, prefix);
  return made;
}
const outboxOf = (k: Kit) => (k.app.mailTransport as ConsoleTransport).outbox;
const post = (k: Kit, url: string, payload: object) =>
  k.app.inject({ method: 'POST', url, payload, headers: { origin: ORIGIN } });
const idOf = async (k: Kit, login: string) =>
  (await k.db.user.findUniqueOrThrow({ where: { login } })).id;
const row = (k: Kit, login: string) => k.db.user.findUniqueOrThrow({ where: { login } });
const unverify = (k: Kit, ...logins: string[]) =>
  k.db.user.updateMany({
    where: { login: { in: logins } },
    data: {
      emailVerifiedAt: null,
      emailVerifyTokenHash: null,
      emailVerifyExpiresAt: null,
      emailVerifySentAt: null,
    },
  });
/** The own address, with the current password (the route of the account page). */
const setOwnEmail = async (k: Kit, who: string, email: string | null) =>
  k.call('PUT', `/api/users/${await idOf(k, `${prefixes.get(k)}-${who}`)}/email`, who, {
    email,
    currentPassword: PASSWORD,
  });

describe('migration 20261215100000_user_email_verified', () => {
  it('is additive and backfills every existing user', () => {
    const sql = readFileSync(
      new URL(
        '../../prisma/migrations/20261215100000_user_email_verified/migration.sql',
        import.meta.url,
      ),
      'utf8',
    );
    expect(sql).not.toMatch(/DROP|RENAME|SET NOT NULL/i);
    expect(sql).toMatch(/ADD COLUMN "emailVerifiedAt" TIMESTAMP\(3\),/);
    expect(sql).toMatch(/UPDATE "User" SET "emailVerifiedAt" = "createdAt";/);
  });
});

describe('REQUIRE_VERIFIED_EMAIL off (the default)', () => {
  let k: Kit;
  beforeAll(async () => {
    k = await kit('evo', false);
    await unverify(k, 'evo-admin', 'evo-viewer');
  }, 600_000);
  afterAll(async () => k.close());

  it('does not block an unconfirmed user', async () => {
    expect((await k.call('GET', '/api/floors', 'admin')).statusCode).toBe(200);
    expect((await k.call('GET', '/api/floors', 'viewer')).statusCode).toBe(200);
  });
});

describe('REQUIRE_VERIFIED_EMAIL on: the gate', () => {
  let k: Kit;
  beforeAll(async () => {
    k = await kit('evg', true);
  }, 600_000);
  beforeEach(async () => {
    await unverify(k, 'evg-admin', 'evg-admin2', 'evg-editor', 'evg-viewer', 'evg-other');
    await k.db.user.updateMany({
      where: { login: { in: ['evg-admin', 'evg-editor'] } },
      data: { email: null },
    });
    outboxOf(k).length = 0;
  });
  afterAll(async () => k.close());

  it('refuses every role that is not confirmed, on reads and writes (no admin bypass)', async () => {
    const calls = [
      ['admin', 'GET', '/api/floors'],
      ['editor', 'GET', '/api/floors'],
      ['viewer', 'GET', '/api/floors'],
      ['admin', 'GET', '/api/access'],
      ['viewer', 'GET', '/api/access'],
      ['admin', 'GET', '/api/users'],
      ['admin', 'GET', '/api/audit'],
      ['admin', 'POST', '/api/floors'],
      ['editor', 'POST', '/api/floors'],
    ] as const;
    for (const [who, method, url] of calls) {
      const res = await k.call(method, url, who, method === 'POST' ? {} : undefined);
      expect([who, url, res.statusCode, errCode(res)]).toEqual([
        who,
        url,
        403,
        'email_not_verified',
      ]);
    }
  });

  it('closes HEAD like GET, and the confirmed user is let through', async () => {
    const cookie = await k.login('viewer');
    const head = await k.app.inject({
      method: 'HEAD',
      url: '/api/floors',
      headers: { origin: ORIGIN, cookie },
    });
    expect(head.statusCode).toBe(403);
  });

  it('lets a confirmed user through', async () => {
    await k.db.user.update({
      where: { login: 'evg-admin' },
      data: { emailVerifiedAt: new Date() },
    });
    expect((await k.call('GET', '/api/floors', 'admin')).statusCode).toBe(200);
    expect((await k.call('GET', '/api/floors', 'viewer')).statusCode).toBe(403);
  });

  it('keeps open: who am I, sign out, the resend, the own address (and only the own one)', async () => {
    expect((await k.call('GET', '/api/auth/me', 'admin')).statusCode).toBe(200);
    expect((await setOwnEmail(k, 'admin', 'evg-admin@example.org')).statusCode).toBe(200);
    const foreign = await k.call(
      'PUT',
      `/api/users/${await idOf(k, 'evg-admin2')}/email`,
      'admin',
      {
        email: 'x@example.org',
      },
    );
    expect([foreign.statusCode, errCode(foreign)]).toEqual([403, 'email_not_verified']);
    k.clock.advance(61_000); // the change of the address just mailed a link
    expect((await k.call('POST', RESEND, 'admin', {})).statusCode).toBe(204);
    expect((await k.call('POST', '/api/auth/logout', 'admin', {})).statusCode).toBe(204);
  });

  it('does not touch the screens and the public routes', async () => {
    expect((await post(k, CONFIRM, { token: 'x'.repeat(43) })).statusCode).toBe(400);
    expect(errCode(await k.player('GET', '/api/player/state'))).not.toBe('email_not_verified');
  });
});

describe('the confirmation link', () => {
  const transport = new ConsoleTransport({
    isProduction: false,
    log: { info: () => undefined, warn: () => undefined, error: () => undefined },
  });
  let k: Kit;
  beforeAll(async () => {
    k = await kit('evl', false, transport);
    await k.db.user.create({
      data: {
        organizationId: k.ids.org,
        login: 'evl-boss',
        passwordHash: (await row(k, 'evl-admin')).passwordHash,
        role: 'owner',
      },
    });
  }, 600_000);
  beforeEach(async () => {
    await unverify(
      k,
      'evl-admin',
      'evl-admin2',
      'evl-editor',
      'evl-viewer',
      'evl-other',
      'evl-boss',
    );
    await k.db.user.updateMany({ where: { organizationId: k.ids.org }, data: { email: null } });
    await k.db.auditLog.deleteMany({ where: { organizationId: k.ids.org } });
    transport.outbox.length = 0;
    k.clock.advance(25 * HOUR); // the hourly and daily mail budgets of the previous test are over
  });
  afterAll(async () => {
    await k.db.user.deleteMany({ where: { login: 'evl-boss' } });
    await k.close();
  });

  /** Sets the own address and returns the token read from the mail. */
  async function issue(who = 'admin', email = `evl-${who}@example.org`) {
    const before = transport.outbox.length;
    k.clock.advance(61_000); // one mail a minute per user
    expect((await setOwnEmail(k, who, email)).statusCode).toBe(200);
    expect(transport.outbox).toHaveLength(before + 1);
    return tokenOf(transport.outbox.at(-1)!.text);
  }
  const confirm = (token: string) => post(k, CONFIRM, { token });

  it('mails the NEW address a one-time link, stores only the hash, and confirms once', async () => {
    const token = await issue();
    const mail = transport.outbox[0] as MailMessage;
    expect(mail.kind).toBe('email_verification');
    expect(mail.to).toBe('evl-admin@example.org');
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(mail.text).toContain('/verify-email#token=');
    const stored = await row(k, 'evl-admin');
    expect(stored.emailVerifyTokenHash).toBe(sha(token));
    expect(JSON.stringify(stored)).not.toContain(token);
    expect(stored.emailVerifiedAt).toBeNull();

    const res = await confirm(token);
    expect(res.statusCode).toBe(204);
    const after = await row(k, 'evl-admin');
    expect(after.emailVerifiedAt).not.toBeNull();
    expect(after.emailVerifyTokenHash).toBeNull();
    // The second use of the same link, a replay, is refused with the one answer.
    const again = await confirm(token);
    expect([again.statusCode, errCode(again)]).toEqual([400, 'invalid_verification_link']);
  });

  it('shows the owner of the list who is not confirmed, without any token', async () => {
    const token = await issue();
    const list = async () => {
      const res = await k.call('GET', '/api/users', 'admin');
      expect(res.body).not.toMatch(/emailVerify|tokenHash/);
      return new Map(
        (res.json() as { items: { login: string; emailVerified: boolean }[] }).items.map((u) => [
          u.login,
          u.emailVerified,
        ]),
      );
    };
    expect((await list()).get('evl-admin')).toBe(false);
    expect((await confirm(token)).statusCode).toBe(204);
    expect((await list()).get('evl-admin')).toBe(true);
  });

  it('two parallel confirms of one link: exactly one wins', async () => {
    const token = await issue();
    const answers = await Promise.all([confirm(token), confirm(token), confirm(token)]);
    expect(answers.map((r) => r.statusCode).sort()).toEqual([204, 400, 400]);
  });

  it('refuses an expired, a malformed, an unknown token and a token of the wrong shape alike', async () => {
    const token = await issue();
    k.clock.advance(25 * HOUR);
    const answers = [];
    for (const t of [token, 'short', 'x'.repeat(43), `${token}${token}`]) {
      const res = await confirm(t);
      answers.push([res.statusCode, errCode(res)]);
    }
    expect(answers).toEqual(Array(4).fill([400, 'invalid_verification_link']));
    expect((await row(k, 'evl-admin')).emailVerifiedAt).toBeNull();
    expect((await post(k, CONFIRM, {})).statusCode).toBe(400);
  });

  it('confirms only the owner of the token: another user, and another clinic, stay unconfirmed', async () => {
    const token = await issue('admin');
    await setOwnEmail(k, 'other', 'evl-other@example.org');
    expect((await confirm(token)).statusCode).toBe(204);
    expect((await row(k, 'evl-admin')).emailVerifiedAt).not.toBeNull();
    for (const login of ['evl-other', 'evl-editor', 'evl-viewer']) {
      expect((await row(k, login)).emailVerifiedAt, login).toBeNull();
    }
  });

  it('a changed address drops the confirmation and the old link; a removed one mails nothing', async () => {
    const first = await issue();
    expect((await confirm(first)).statusCode).toBe(204);
    // The same address again: nothing changes, nothing is mailed.
    transport.outbox.length = 0;
    expect((await setOwnEmail(k, 'admin', 'evl-admin@example.org')).statusCode).toBe(200);
    expect(transport.outbox).toHaveLength(0);
    expect((await row(k, 'evl-admin')).emailVerifiedAt).not.toBeNull();
    k.clock.advance(61_000);

    const second = await issue('admin', 'evl-new@example.org');
    expect(transport.outbox.at(-1)!.to).toBe('evl-new@example.org');
    expect((await row(k, 'evl-admin')).emailVerifiedAt).toBeNull();
    const third = await issue('admin', 'evl-newer@example.org');
    // Only the newest link works: the link of the older address is dead.
    expect((await confirm(second)).statusCode).toBe(400);
    expect((await confirm(third)).statusCode).toBe(204);

    transport.outbox.length = 0;
    expect((await setOwnEmail(k, 'admin', null)).statusCode).toBe(200);
    expect(transport.outbox).toHaveLength(0);
    const cleared = await row(k, 'evl-admin');
    expect([cleared.email, cleared.emailVerifiedAt, cleared.emailVerifyTokenHash]).toEqual([
      null,
      null,
      null,
    ]);
  });

  it('the owner sets a colleague address: the mail goes to the colleague, who stays unconfirmed', async () => {
    const boss = await k.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { login: 'evl-boss', password: PASSWORD },
      headers: { origin: ORIGIN },
    });
    const cookie = ([] as string[])
      .concat(boss.headers['set-cookie'] as string[])[0]!
      .split(';')[0]!;
    const set = await k.app.inject({
      method: 'PUT',
      url: `/api/users/${await idOf(k, 'evl-editor')}/email`,
      payload: { email: 'evl-editor@example.org' },
      headers: { origin: ORIGIN, cookie },
    });
    expect(set.statusCode).toBe(200);
    expect(transport.outbox.map((m) => m.to)).toEqual(['evl-editor@example.org']);
    expect((await row(k, 'evl-editor')).emailVerifiedAt).toBeNull();
  });

  it('a failed delivery does not fail the change and is journalled without the link', async () => {
    const real = transport.send.bind(transport);
    transport.send = async () => {
      throw new Error('smtp down');
    };
    try {
      expect((await setOwnEmail(k, 'admin', 'evl-admin@example.org')).statusCode).toBe(200);
    } finally {
      transport.send = real;
    }
    await k.app.auditIdle();
    const rows = await k.db.auditLog.findMany({
      where: { organizationId: k.ids.org, action: 'email.verify.request' },
    });
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows[0]!.details)).toContain('"delivered":false');
    expect((await row(k, 'evl-admin')).emailVerifiedAt).toBeNull();
  });

  it('writes no token and no link to the journal or the logs, and masks the address', async () => {
    const token = await issue();
    expect((await confirm(token)).statusCode).toBe(204);
    await k.app.auditIdle();
    const rows = await k.db.auditLog.findMany({ where: { organizationId: k.ids.org } });
    const dump = JSON.stringify(rows);
    expect(dump).not.toContain(token);
    expect(dump).not.toContain('evl-admin@example.org');
    expect(dump).toContain('email.verify.confirm');
    expect(k.logs.join('')).not.toContain(token);
  });

  describe('resend', () => {
    it('needs a session', async () => {
      expect((await post(k, RESEND, {})).statusCode).toBe(401);
    });

    it('names the daily ceiling honestly, with the wait of its window', async () => {
      const email = 'evl-full@example.org';
      await k.db.user.update({ where: { login: 'evl-viewer' }, data: { email } });
      for (let i = 0; i < 10; i += 1) k.app.invitationRecipients.recordVerification('x', email);
      const res = await k.call('POST', RESEND, 'viewer', {});
      expect([res.statusCode, errCode(res)]).toEqual([429, 'mail_daily_limit']);
      expect(res.body).not.toContain('уже надіслано');
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(23 * 3600);
      expect(transport.outbox).toHaveLength(0);
    });

    it('mails the current address, at most once a minute and five an hour', async () => {
      await k.db.user.update({
        where: { login: 'evl-viewer' },
        data: { email: 'evl-v@example.org' },
      });
      expect((await k.call('POST', RESEND, 'viewer', {})).statusCode).toBe(204);
      expect(transport.outbox).toHaveLength(1);
      const soon = await k.call('POST', RESEND, 'viewer', {});
      expect([soon.statusCode, errCode(soon)]).toEqual([429, 'too_soon']);
      expect(Number(soon.headers['retry-after'])).toBeGreaterThan(0);
      expect(transport.outbox).toHaveLength(1);
      // Every send makes the previous link useless.
      const firstToken = tokenOf(transport.outbox[0]!.text);
      for (let i = 0; i < 4; i += 1) {
        k.clock.advance(61_000);
        expect((await k.call('POST', RESEND, 'viewer', {})).statusCode).toBe(204);
      }
      k.clock.advance(61_000);
      const capped = await k.call('POST', RESEND, 'viewer', {});
      expect([capped.statusCode, errCode(capped)]).toEqual([429, 'too_soon']);
      expect(transport.outbox).toHaveLength(5);
      expect((await confirm(firstToken)).statusCode).toBe(400);
      expect((await confirm(tokenOf(transport.outbox.at(-1)!.text))).statusCode).toBe(204);
    });

    it('A -> B -> A -> B: the mail does not always go, the answer says so, the old links are dead', async () => {
      const put = async (email: string) => {
        const res = await setOwnEmail(k, 'admin', email);
        expect(res.statusCode).toBe(200);
        return (res.json() as { verificationMail: string }).verificationMail;
      };
      const seen: string[] = [];
      for (const email of ['evl-a@example.org', 'evl-b@example.org', 'evl-a@example.org']) {
        seen.push(await put(email));
      }
      // The first goes; the rest fall inside the minute of the first: no mail, a clear answer.
      expect(seen).toEqual(['sent', 'throttled', 'throttled']);
      expect(transport.outbox.map((m) => m.to)).toEqual(['evl-a@example.org']);
      expect((await row(k, 'evl-admin')).emailVerifyTokenHash).toBeNull();
      // After the minute the resend mails the CURRENT address, and the first link is dead.
      const first = tokenOf(transport.outbox[0]!.text);
      k.clock.advance(61_000);
      expect((await k.call('POST', RESEND, 'admin', {})).statusCode).toBe(204);
      expect(transport.outbox.at(-1)!.to).toBe('evl-a@example.org');
      expect((await confirm(first)).statusCode).toBe(400);
      expect(await put('evl-b@example.org')).toBe('throttled');
    });

    it('a day allows ten mails, then a clear wait', async () => {
      await k.db.user.update({
        where: { login: 'evl-viewer' },
        data: { email: 'evl-v@example.org' },
      });
      for (let i = 0; i < 10; i += 1) {
        k.clock.advance(i % 5 === 0 ? HOUR : 61_000); // five an hour
        expect((await k.call('POST', RESEND, 'viewer', {})).statusCode, String(i)).toBe(204);
      }
      k.clock.advance(HOUR);
      const capped = await k.call('POST', RESEND, 'viewer', {});
      expect([capped.statusCode, errCode(capped)]).toEqual([429, 'too_soon']);
      expect(Number(capped.headers['retry-after'])).toBeGreaterThan(3600);
      expect(transport.outbox).toHaveLength(10);
    });

    it('a failed delivery answers 502 mail_failed and costs neither the cooldown nor an attempt', async () => {
      await k.db.user.update({
        where: { login: 'evl-viewer' },
        data: { email: 'evl-v@example.org' },
      });
      const real = transport.send.bind(transport);
      transport.send = async () => {
        throw new Error('smtp down');
      };
      try {
        for (let i = 0; i < 7; i += 1) {
          const res = await k.call('POST', RESEND, 'viewer', {});
          expect([res.statusCode, errCode(res)]).toEqual([502, 'mail_failed']);
        }
      } finally {
        transport.send = real;
      }
      const stored = await row(k, 'evl-viewer');
      expect([stored.emailVerifySentAt, stored.emailVerifyTokenHash]).toEqual([null, null]);
      // Right after, with the mail server back, the very next press works (7 failures spent nothing).
      expect((await k.call('POST', RESEND, 'viewer', {})).statusCode).toBe(204);
    });

    it('the Retry-After of a spent hour is the real rest of the window', async () => {
      await k.db.user.update({
        where: { login: 'evl-viewer' },
        data: { email: 'evl-v@example.org' },
      });
      for (let i = 0; i < 5; i += 1) {
        expect((await k.call('POST', RESEND, 'viewer', {})).statusCode).toBe(204);
        k.clock.advance(61_000);
      }
      const capped = await k.call('POST', RESEND, 'viewer', {});
      expect(capped.statusCode).toBe(429);
      // 5 x 61 s passed since the first mail: 3600 - 305 = 3295 s of the hour remain.
      expect(Number(capped.headers['retry-after'])).toBe(3295);
    });

    it('says what is wrong without an address and does nothing when confirmed', async () => {
      await k.login('editor'); // the owner's change of the address ended its sessions
      const none = await k.call('POST', RESEND, 'editor', {});
      expect([none.statusCode, errCode(none)]).toEqual([409, 'no_email']);
      await k.db.user.update({
        where: { login: 'evl-viewer' },
        data: { email: 'evl-v@example.org', emailVerifiedAt: new Date() },
      });
      expect((await k.call('POST', RESEND, 'viewer', {})).statusCode).toBe(204);
      expect(transport.outbox).toHaveLength(0);
    });

    it('works only for the signed-in user: nothing in the body picks another account', async () => {
      await k.db.user.updateMany({
        where: { login: { in: ['evl-viewer', 'evl-other'] } },
        data: { email: 'same@example.org' },
      });
      expect(
        (await k.call('POST', RESEND, 'viewer', { userId: await idOf(k, 'evl-other') })).statusCode,
      ).toBe(400);
      expect((await k.call('POST', RESEND, 'viewer', {})).statusCode).toBe(204);
      expect((await row(k, 'evl-other')).emailVerifyTokenHash).toBeNull();
    });
  });
});

describe('other mailed links confirm the address', () => {
  const transport = new ConsoleTransport({
    isProduction: false,
    log: { info: () => undefined, warn: () => undefined, error: () => undefined },
  });
  let k: Kit;
  beforeAll(async () => {
    k = await kit('evx', false, transport);
  }, 600_000);
  afterAll(async () => k.close());

  it('accepting an invitation confirms the address it was sent to', async () => {
    const res = await k.call('POST', '/api/invitations', 'admin', {
      email: 'evx-new@example.org',
      role: 'editor',
    });
    expect(res.statusCode, res.body).toBe(201);
    const token = /token=([A-Za-z0-9_-]+)/.exec(transport.outbox.at(-1)!.text)![1]!;
    const accepted = await post(k, '/api/auth/invitations/accept', {
      token,
      login: 'evx-newbie',
      name: 'N',
      password: 'Another-Long-Passw0rd',
    });
    expect(accepted.statusCode, accepted.body).toBe(201);
    const user = await row(k, 'evx-newbie');
    expect(user.email).toBe('evx-new@example.org');
    expect(user.emailVerifiedAt).not.toBeNull();
  });

  it('a password reset by the link confirms an unconfirmed address, and keeps a confirmed date', async () => {
    await unverify(k, 'evx-viewer', 'evx-editor');
    await k.db.user.updateMany({
      where: { login: { in: ['evx-viewer', 'evx-editor'] } },
      data: { email: null },
    });
    await k.db.user.update({
      where: { login: 'evx-viewer' },
      data: { email: 'evx-v@example.org' },
    });
    const earlier = new Date('2026-01-01T00:00:00Z');
    await k.db.user.update({
      where: { login: 'evx-editor' },
      data: { email: 'evx-e@example.org', emailVerifiedAt: earlier },
    });
    for (const identifier of ['evx-v@example.org', 'evx-e@example.org']) {
      k.clock.advance(2 * HOUR);
      expect((await post(k, '/api/auth/password-reset/request', { identifier })).statusCode).toBe(
        202,
      );
      await k.app.recovery.idle();
      const reset = tokenOf(transport.outbox.at(-1)!.text);
      const done = await post(k, '/api/auth/password-reset/confirm', {
        token: reset,
        password: 'Another-Long-Passw0rd',
      });
      expect(done.statusCode, done.body).toBe(204);
    }
    expect((await row(k, 'evx-viewer')).emailVerifiedAt).not.toBeNull();
    expect((await row(k, 'evx-editor')).emailVerifiedAt).toEqual(earlier);
  });
});

describe('REQUIRE_VERIFIED_EMAIL in the configuration', () => {
  const env = { NODE_ENV: 'test', CORS_ORIGINS: ORIGIN };
  it('is off by default and when empty, on only for "true", and refuses nonsense', () => {
    expect(loadConfig(env).requireVerifiedEmail).toBe(false);
    expect(loadConfig({ ...env, REQUIRE_VERIFIED_EMAIL: '' }).requireVerifiedEmail).toBe(false);
    expect(loadConfig({ ...env, REQUIRE_VERIFIED_EMAIL: 'false' }).requireVerifiedEmail).toBe(
      false,
    );
    expect(loadConfig({ ...env, REQUIRE_VERIFIED_EMAIL: 'true' }).requireVerifiedEmail).toBe(true);
    expect(() => loadConfig({ ...env, REQUIRE_VERIFIED_EMAIL: 'yes' })).toThrow(
      /REQUIRE_VERIFIED_EMAIL/,
    );
  });
});
