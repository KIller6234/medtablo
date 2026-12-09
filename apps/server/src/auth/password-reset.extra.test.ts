// Extra edge cases of "forgot password" (P1.17): the one-hour boundary, hostile identifiers, the
// effect on lock and sessions, a removed clinic, one link per account, and secrets out of logs.
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ConsoleTransport } from '../mail/index.js';
import { makeKit, ORIGIN, type Kit } from '../screens/test-kit.js';

const NEW = 'Another-Long-Passw0rd';
const HOUR = 3_600_000;
const OPEN = {
  loginRateLimit: { max: 1000, timeWindowMs: 60_000 },
  authRateLimit: { max: 1000, timeWindowMs: 60_000 },
  resetRateLimit: { max: 1000, timeWindowMs: 60_000 },
};
let k: Kit;
const outbox = () => (k.app.mailTransport as ConsoleTransport).outbox;
const tokenOf = (text: string) => /#token=([A-Za-z0-9_-]+)/.exec(text)?.[1] ?? '';
const sha = (v: string) => createHash('sha256').update(v).digest('hex');
const post = (url: string, payload: unknown) =>
  k.app.inject({ method: 'POST', url, payload: payload as object, headers: { origin: ORIGIN } });
const request = async (identifier: unknown) => {
  const res = await post('/api/auth/password-reset/request', { identifier });
  await k.app.recovery.idle();
  await k.app.auditIdle();
  return res;
};
const confirm = (token: string, password = NEW) =>
  post('/api/auth/password-reset/confirm', { token, password });
async function token(identifier = 'rsx-admin') {
  const before = outbox().length;
  expect((await request(identifier)).statusCode).toBe(202);
  expect(outbox().length).toBe(before + 1);
  return tokenOf(outbox().at(-1)!.text);
}

beforeAll(async () => {
  k = await makeKit({ prefix: 'rsx', app: { mail: { resetMinMs: 0 }, auth: OPEN } });
  await k.db.user.update({
    where: { login: 'rsx-admin' },
    data: { email: 'rsx-admin@example.org' },
  });
}, 600_000);
beforeEach(async () => {
  await k.db.passwordResetToken.deleteMany({
    where: { organizationId: { in: [k.ids.org, k.ids.other] } },
  });
  k.clock.advance(2 * HOUR);
  outbox().length = 0;
});
afterAll(async () => {
  await k.close();
});

describe('link lifetime on the exact boundary', () => {
  it('is expired at expiresAt itself and valid one millisecond before it', async () => {
    const a = await token();
    await k.db.passwordResetToken.updateMany({
      where: { tokenHash: sha(a) },
      data: { expiresAt: new Date(k.clock.now()) },
    });
    expect((await confirm(a)).statusCode).toBe(400);

    k.clock.advance(61_000);
    const b = await token();
    await k.db.passwordResetToken.updateMany({
      where: { tokenHash: sha(b) },
      data: { expiresAt: new Date(k.clock.now() + 1) },
    });
    expect((await confirm(b)).statusCode).toBe(204);
  });

  it('is issued for one hour by the clock', async () => {
    const t = await token();
    const row = await k.db.passwordResetToken.findUniqueOrThrow({ where: { tokenHash: sha(t) } });
    expect(row.expiresAt.getTime()).toBe(k.clock.now() + HOUR);
  });
});

describe('hostile identifiers', () => {
  it.each([
    ['empty', ''],
    ['only spaces', '    '],
    ['number', 5],
    ['object', { $ne: 1 }],
    ['array', ['rsx-admin']],
    ['null', null],
    ['too long', 'a'.repeat(255)],
  ])('refuses %s with 400 and writes nothing', async (_n, value) => {
    const res = await post('/api/auth/password-reset/request', { identifier: value });
    expect(res.statusCode).toBe(400);
    expect(outbox()).toHaveLength(0);
  });

  it.each([
    ['CRLF', 'rsx-admin@example.org\r\nBcc: evil@example.org'],
    ['SQL-ish', "x' OR '1'='1"],
    ['unicode', 'Іван@приклад.укр'],
    ['wildcard', '%'],
    ['at sign only', '@'],
  ])('%s: generic 202 and no mail', async (_n, value) => {
    const res = await request(value);
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ ok: true });
    expect(outbox()).toHaveLength(0);
  });

  it('is case and space insensitive for the address', async () => {
    await request('  RSX-Admin@Example.ORG ');
    expect(outbox().map((m) => m.to)).toEqual(['rsx-admin@example.org']);
    for (const m of outbox()) expect(m.to).not.toMatch(/[\r\n]/);
  });

  it('does not tell a locked account from a free one', async () => {
    await k.db.user.update({
      where: { login: 'rsx-editor' },
      data: { lockedUntil: new Date(k.clock.now() + HOUR) },
    });
    try {
      const a = await post('/api/auth/password-reset/request', { identifier: 'rsx-editor' });
      const b = await post('/api/auth/password-reset/request', { identifier: 'nobody-x' });
      expect([a.statusCode, a.body]).toEqual([b.statusCode, b.body]);
    } finally {
      await k.db.user.update({ where: { login: 'rsx-editor' }, data: { lockedUntil: null } });
    }
  });
});

describe('what a successful reset does', () => {
  it('unlocks the account, zeroes the counter, drops the sessions and lets the new password in', async () => {
    const id = (await k.db.user.findUniqueOrThrow({ where: { login: 'rsx-admin' } })).id;
    await k.db.user.update({
      where: { id },
      data: { failedAttempts: 5, lockedUntil: new Date(k.clock.now() + HOUR) },
    });
    const t = await token();
    expect((await confirm(t)).statusCode).toBe(204);
    const user = await k.db.user.findUniqueOrThrow({ where: { id } });
    expect([user.failedAttempts, user.lockedUntil]).toEqual([0, null]);
    expect(await k.db.session.count({ where: { userId: id } })).toBe(0);
    const signIn = await post('/api/auth/login', { login: 'rsx-admin', password: NEW });
    expect(signIn.statusCode, signIn.body).toBe(200);
    const old = await post('/api/auth/login', {
      login: 'rsx-admin',
      password: 'wrong-old-pass-xx',
    });
    expect(old.statusCode).toBe(401);
  });

  it('keeps the sessions and the password of the other accounts', async () => {
    const sessions = await k.db.session.count({
      where: { user: { login: { in: ['rsx-editor', 'rsx-viewer', 'rsx-other'] } } },
    });
    expect(sessions).toBeGreaterThan(0);
    const before = (await k.db.user.findUniqueOrThrow({ where: { login: 'rsx-editor' } }))
      .passwordHash;
    expect((await confirm(await token())).statusCode).toBe(204);
    expect(
      await k.db.session.count({
        where: { user: { login: { in: ['rsx-editor', 'rsx-viewer', 'rsx-other'] } } },
      }),
    ).toBe(sessions);
    expect(
      (await k.db.user.findUniqueOrThrow({ where: { login: 'rsx-editor' } })).passwordHash,
    ).toBe(before);
  });

  it('a second link of the same account dies when the first one is used', async () => {
    const first = await token();
    k.clock.advance(61_000);
    const second = await token(); // cancels the first
    expect((await confirm(first)).statusCode).toBe(400);
    expect((await confirm(second)).statusCode).toBe(204);
    expect((await confirm(second)).statusCode).toBe(400);
  });

  it('answers the same and writes nothing for a clinic removed after the request', async () => {
    const t = await token();
    await k.db.organization.update({ where: { id: k.ids.org }, data: { deletedAt: new Date() } });
    try {
      const hash = (await k.db.user.findUniqueOrThrow({ where: { login: 'rsx-admin' } }))
        .passwordHash;
      expect((await confirm(t)).statusCode).toBe(400);
      expect(
        (await k.db.user.findUniqueOrThrow({ where: { login: 'rsx-admin' } })).passwordHash,
      ).toBe(hash);
      outbox().length = 0;
      expect((await request('rsx-admin')).statusCode).toBe(202);
      expect(outbox()).toHaveLength(0);
    } finally {
      await k.db.organization.update({ where: { id: k.ids.org }, data: { deletedAt: null } });
    }
  });

  it('does not put the token or the new password into the server log, nor into the journal', async () => {
    const logsBefore = k.logs.length;
    const t = await token();
    await confirm(t, 'Very-Secret-Passw0rd-xyz');
    await k.app.auditIdle();
    expect(k.logs.slice(logsBefore).join('\n')).not.toContain(t);
    expect(k.logs.slice(logsBefore).join('\n')).not.toContain('Very-Secret-Passw0rd-xyz');
    const rows = await k.db.auditLog.findMany({ where: { organizationId: k.ids.org } });
    expect(JSON.stringify(rows)).not.toContain(t);
    expect(JSON.stringify(rows)).not.toContain('Very-Secret-Passw0rd-xyz');
  });

  it('sets the no-store and no-referrer headers on the confirm answer, success and failure', async () => {
    for (const t of [await token(), 'A'.repeat(43)]) {
      const res = await confirm(t);
      expect(res.headers['referrer-policy']).toBe('no-referrer');
      expect(res.headers['cache-control']).toBe('no-store');
    }
  });
});

describe('per-account limit counters', () => {
  it('counts the fourth request in the hour silently and starts again after the hour', async () => {
    for (let i = 0; i < 3; i++) {
      await request('rsx-admin');
      k.clock.advance(61_000);
    }
    expect(outbox()).toHaveLength(3);
    const fourth = await request('rsx-admin');
    expect(fourth.statusCode).toBe(202);
    expect(outbox()).toHaveLength(3);
    k.clock.advance(HOUR + 1);
    await request('rsx-admin');
    expect(outbox()).toHaveLength(4);
  });

  it('an unknown identifier is rate counted too and still answers the same', async () => {
    const codes = new Set<number>();
    for (let i = 0; i < 6; i++) codes.add((await request('ghost-account')).statusCode);
    expect([...codes]).toEqual([202]);
    expect(outbox()).toHaveLength(0);
  });
});
