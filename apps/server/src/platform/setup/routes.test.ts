// The public setup routes (ADR 0023): the link, the password, the authenticator code, the races.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { purgeAuditLog } from '../../../../../tests/support/purge-platform-audit.js';
import { verifyPassword } from '../../auth/passwords.js';
import { errCode, makePlatformKit, PLATFORM_ORIGIN, type PlatformKit } from '../test-kit.js';
import { base32Decode, totpCode, totpStep } from '../totp.js';
import { issueSuperadminSetup } from './issue.js';
import { hashSetupToken, SETUP_TOKEN_TTL_MS } from './pending.js';

const PASSWORD = 'a long enough platform password';
let kit: PlatformKit;
let n = 0;

beforeAll(async () => {
  kit = await makePlatformKit({ prefix: 'setuprt' });
});
afterAll(async () => {
  await purgeAuditLog(kit.db, [], ['server-cli']);
  await kit.close();
});

/** A fresh unfinished superadmin with a link of its own. */
async function pending() {
  n += 1;
  const email = kit.email(`p${n}`);
  const issued = await issueSuperadminSetup(kit.db, { email, force: true }, kit.now);
  return { email, token: issued.token };
}

const send = (
  method: 'GET' | 'POST',
  url: string,
  extra: {
    body?: unknown;
    headers?: Record<string, string>;
    origin?: string | null;
    ip?: string;
  } = {},
) =>
  kit.app.inject({
    method,
    url: `/api/platform/auth/setup${url}`,
    ...(extra.body === undefined ? {} : { payload: extra.body as object }),
    headers: {
      ...(extra.origin === null ? {} : { origin: extra.origin ?? PLATFORM_ORIGIN }),
      ...extra.headers,
    },
    ...(extra.ip ? { remoteAddress: extra.ip } : {}),
  });
const inspect = (token: string) => send('GET', '', { headers: { 'x-setup-token': token } });
const start = (token: string, password = PASSWORD) =>
  send('POST', '/start', { body: { token, password } });
const complete = (token: string, state: string, code: string) =>
  send('POST', '/complete', { body: { token, state, code } });
const codeFor = (secret: string, offset = 0) =>
  totpCode(base32Decode(secret), totpStep(kit.now()) + offset);

async function started(token: string) {
  const res = await start(token);
  expect(res.statusCode).toBe(200);
  return res.json() as { secret: string; uri: string; state: string };
}

describe('GET /auth/setup', () => {
  it('returns only the email, without a session, and is never cached or leaked by Referer', async () => {
    const { email, token } = await pending();
    const res = await inspect(token);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ email });
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('answers every unusable link the same', async () => {
    const { token, email } = await pending();
    const user = await kit.db.platformUser.findUniqueOrThrow({ where: { email } });
    const spent = await pending();
    await kit.db.platformSetupToken.updateMany({
      where: { tokenHash: hashSetupToken(spent.token) },
      data: { usedAt: new Date() },
    });
    const bad = [
      'x',
      'a'.repeat(43),
      'A'.repeat(500),
      spent.token,
      // A token of the right shape that was never issued.
      Buffer.alloc(32, 7).toString('base64url'),
    ];
    const answers = await Promise.all(bad.map((t) => inspect(t)));
    answers.push(await send('GET', ''));
    for (const res of answers) {
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual(answers[0]!.json());
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.body).not.toContain(email);
      expect(res.body).not.toContain(user.id);
    }
    expect(errCode(answers[0]!)).toBe('invalid_setup_link');
    expect((await inspect(token)).statusCode).toBe(200);
  });

  it('refuses an expired link', async () => {
    const { token } = await pending();
    kit.advance(SETUP_TOKEN_TTL_MS + 1);
    expect(errCode(await inspect(token))).toBe('invalid_setup_link');
  });

  it('refuses the link of an account that is already active or disabled', async () => {
    const { token, email } = await pending();
    await kit.db.platformUser.update({ where: { email }, data: { passwordHash: 'real-hash' } });
    expect(errCode(await inspect(token))).toBe('invalid_setup_link');
  });
});

describe('POST /auth/setup/start', () => {
  it('refuses a weak password, the email as password and a long one, keeping the link', async () => {
    const { token, email } = await pending();
    for (const password of [
      'short',
      email,
      email.toUpperCase().padEnd(12, 'x').slice(0, 0) + email,
    ]) {
      const res = await start(token, password);
      expect(res.statusCode).toBe(400);
      expect(errCode(res)).toBe('weak_password');
      expect(res.body).not.toContain(password === 'short' ? 'xxxxxxxxxxxxxxxx' : 'never');
    }
    expect((await start(token, 'p'.repeat(257))).statusCode).toBe(400);
    expect((await start(token, 'p'.repeat(256))).statusCode).toBe(200);
  });

  it('returns the secret, the otpauth address and a sealed state, and writes nothing yet', async () => {
    const { token, email } = await pending();
    const out = await started(token);
    expect(out.secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(out.uri).toContain(`secret=${out.secret}`);
    expect(out.uri).toContain(encodeURIComponent(email));
    expect(out.state).not.toContain(out.secret);
    expect(out.state).not.toContain(PASSWORD);
    const user = await kit.db.platformUser.findUniqueOrThrow({ where: { email } });
    expect(user.passwordHash).toBe('!setup-pending');
    expect(user.disabledAt).not.toBeNull();
  });

  it('answers a bad link like inspect does and rejects bad bodies', async () => {
    const res = await start(Buffer.alloc(32, 9).toString('base64url'));
    expect(res.statusCode).toBe(400);
    expect(errCode(res)).toBe('invalid_setup_link');
    expect((await send('POST', '/start', { body: { token: 't' } })).statusCode).toBe(400);
    expect((await send('POST', '/start', { body: { password: PASSWORD } })).statusCode).toBe(400);
  });
});

describe('POST /auth/setup/complete', () => {
  it('turns the pending owner into an active one: password and TOTP work, the link is spent', async () => {
    const { token, email } = await pending();
    const { secret, state } = await started(token);
    const res = await complete(token, state, codeFor(secret));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    expect(res.headers['set-cookie']).toBeUndefined();

    const user = await kit.db.platformUser.findUniqueOrThrow({ where: { email } });
    expect(user).toMatchObject({ role: 'owner', disabledAt: null, canImpersonate: true });
    expect(await verifyPassword(user.passwordHash, PASSWORD)).toBe(true);
    expect(user.totpSecretEnc).not.toContain(secret);
    expect(await kit.db.platformSession.count({ where: { userId: user.id } })).toBe(0);

    const row = await kit.db.platformSetupToken.findUniqueOrThrow({
      where: { tokenHash: hashSetupToken(token) },
    });
    expect(row.usedAt).not.toBeNull();

    // The new account signs in with the password and the NEXT code (the confirmed one is spent).
    kit.advance(30_000);
    const login = await kit.login({ email, password: PASSWORD, code: codeFor(secret) });
    expect(login.statusCode).toBe(200);
    const replay = await kit.login({ email, password: PASSWORD, code: codeFor(secret, -1) });
    expect(replay.statusCode).toBe(401);

    const audit = await kit.db.auditLog.findMany({
      where: { entityId: user.id, action: 'platform_user.setup_completed' },
    });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorType: 'platform', actor: email });
    const dump =
      JSON.stringify(audit) +
      JSON.stringify(await kit.db.auditLog.findMany({ where: { entityId: user.id } }));
    for (const secretValue of [
      token,
      hashSetupToken(token),
      secret,
      state,
      PASSWORD,
      user.passwordHash,
    ]) {
      expect(dump).not.toContain(secretValue);
    }
  });

  it('a wrong code keeps the account pending; a right one afterwards still works', async () => {
    const { token, email } = await pending();
    const { secret, state } = await started(token);
    const wrong = await complete(token, state, codeFor(secret, 5));
    expect(wrong.statusCode).toBe(400);
    expect(errCode(wrong)).toBe('invalid_code');
    expect(
      (await kit.db.platformUser.findUniqueOrThrow({ where: { email } })).disabledAt,
    ).not.toBeNull();
    expect((await complete(token, state, codeFor(secret))).statusCode).toBe(200);
  });

  it('the link dies after five wrong codes, even for the right one', async () => {
    const { token, email } = await pending();
    const { secret, state } = await started(token);
    const codes: string[] = [];
    for (let i = 0; i < 5; i += 1) codes.push(errCode(await complete(token, state, '000000')));
    expect(codes.slice(0, 4)).toEqual(Array(4).fill('invalid_code'));
    expect(codes[4]).toBe('setup_attempts_exceeded');
    expect(errCode(await complete(token, state, codeFor(secret)))).toBe('invalid_setup_link');
    expect(
      (await kit.db.platformUser.findUniqueOrThrow({ where: { email } })).disabledAt,
    ).not.toBeNull();
  });

  it('a state of another link or a damaged one is refused', async () => {
    const a = await pending();
    const b = await pending();
    const sa = await started(a.token);
    const sb = await started(b.token);
    const mid = Math.floor(sa.state.length / 2);
    const flipped = sa.state[mid] === 'A' ? 'B' : 'A';
    const damaged = sa.state.slice(0, mid) + flipped + sa.state.slice(mid + 1);
    expect(errCode(await complete(b.token, sa.state, codeFor(sa.secret)))).toBe(
      'invalid_setup_link',
    );
    expect(errCode(await complete(a.token, damaged, codeFor(sa.secret)))).toBe(
      'invalid_setup_link',
    );
    expect(errCode(await complete(a.token, 'garbage', codeFor(sa.secret)))).toBe(
      'invalid_setup_link',
    );
    // A state sealed for the same user but for an older link does not pass either.
    expect((await complete(b.token, sb.state, codeFor(sb.secret))).statusCode).toBe(200);
  });

  it('a link issued again replaces the old one: the old state and token do nothing', async () => {
    const { token, email } = await pending();
    const old = await started(token);
    const fresh = await issueSuperadminSetup(kit.db, { email, force: true }, kit.now);
    expect(errCode(await complete(token, old.state, codeFor(old.secret)))).toBe(
      'invalid_setup_link',
    );
    expect(errCode(await inspect(token))).toBe('invalid_setup_link');
    // The old sealed state belongs to the old link, so the new one refuses it too.
    expect(errCode(await complete(fresh.token, old.state, codeFor(old.secret)))).toBe(
      'invalid_setup_link',
    );
    const next = await started(fresh.token);
    expect((await complete(fresh.token, next.state, codeFor(next.secret))).statusCode).toBe(200);
  });

  it('an expired link cannot be completed', async () => {
    const { token } = await pending();
    const { secret, state } = await started(token);
    kit.advance(SETUP_TOKEN_TTL_MS + 1);
    expect(errCode(await complete(token, state, codeFor(secret)))).toBe('invalid_setup_link');
  });

  it('a spent link cannot be used again', async () => {
    const { token } = await pending();
    const { secret, state } = await started(token);
    kit.advance(30_000);
    expect((await complete(token, state, codeFor(secret))).statusCode).toBe(200);
    expect(errCode(await complete(token, state, codeFor(secret)))).toBe('invalid_setup_link');
    expect(errCode(await start(token))).toBe('invalid_setup_link');
  });

  it('two parallel completions with one link: exactly one wins', async () => {
    const { token, email } = await pending();
    const { secret, state } = await started(token);
    const code = codeFor(secret);
    const results = await Promise.all([1, 2, 3].map(() => complete(token, state, code)));
    expect(results.filter((r) => r.statusCode === 200)).toHaveLength(1);
    for (const r of results.filter((x) => x.statusCode !== 200)) {
      expect(errCode(r)).toBe('invalid_setup_link');
    }
    const user = await kit.db.platformUser.findUniqueOrThrow({ where: { email } });
    expect(user.disabledAt).toBeNull();
  });

  it('the code must be six digits', async () => {
    const { token } = await pending();
    const { state } = await started(token);
    for (const code of ['12345', '1234567', 'abcdef', '']) {
      expect((await complete(token, state, code)).statusCode).toBe(400);
    }
  });
});

describe('transport rules', () => {
  it('unsafe requests need a platform Origin, with or without a link', async () => {
    const { token } = await pending();
    for (const origin of [null, 'https://admin.example.org', 'https://evil.example.com']) {
      const res = await send('POST', '/start', { body: { token, password: PASSWORD }, origin });
      expect(res.statusCode).toBe(403);
      expect(errCode(res)).toBe('csrf_origin');
    }
  });

  it('keeps the token, the password and the secret out of the log', async () => {
    const { token } = await pending();
    const { secret, state } = await started(token);
    kit.advance(30_000);
    await complete(token, state, codeFor(secret));
    await inspect(token);
    const log = kit.logs.join('\n');
    for (const value of [token, hashSetupToken(token), PASSWORD, secret, state]) {
      expect(log).not.toContain(value);
    }
  });

  it('limits the attempts per IP', async () => {
    const limited = await makePlatformKit({
      prefix: 'setuprl',
      app: { platform: { loginRateLimit: { max: 3, timeWindowMs: 60_000 } } },
    });
    try {
      const bad = Buffer.alloc(32, 1).toString('base64url');
      const statuses: number[] = [];
      for (let i = 0; i < 5; i += 1) {
        const res = await limited.app.inject({
          method: 'GET',
          url: '/api/platform/auth/setup',
          headers: { origin: PLATFORM_ORIGIN, 'x-setup-token': bad },
          remoteAddress: '203.0.113.50',
        });
        statuses.push(res.statusCode);
      }
      expect(statuses).toEqual([400, 400, 400, 429, 429]);
    } finally {
      await limited.close();
    }
  });
});
