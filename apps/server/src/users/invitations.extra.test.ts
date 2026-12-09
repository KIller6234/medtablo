// Extra edge cases of invitations (P1.17): TTL on the exact boundary, hostile e-mails, parallel
// invites, the headers of the public route, role ceiling and the secrets staying out of logs.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ConsoleTransport } from '../mail/index.js';
import { errCode, makeKit, ORIGIN, type Kit } from '../screens/test-kit.js';

const DAY = 86_400_000;
const PASSWORD = 'Another-Long-Passw0rd';
let k: Kit;
let seq = 0;
const outbox = () => (k.app.mailTransport as ConsoleTransport).outbox;
const tokenOf = (text: string) => /token=([A-Za-z0-9_-]+)/.exec(text)?.[1] ?? '';
const email = () => `extra-${++seq}@example.org`;
const invite = (who: string, body: object) => k.call('POST', '/api/invitations', who, body);
const accept = (body: object) =>
  k.app.inject({
    method: 'POST',
    url: '/api/auth/invitations/accept',
    payload: body,
    headers: { origin: ORIGIN },
  });
const acceptBody = (token: string, over: object = {}) => ({
  token,
  login: `inx-new-${++seq}`,
  name: 'Нова Людина',
  password: PASSWORD,
  ...over,
});
async function invited(role = 'editor') {
  const res = await invite('admin', { email: email(), role });
  expect(res.statusCode, res.body).toBe(201);
  return {
    id: (res.json() as { invitation: { id: string } }).invitation.id,
    token: tokenOf(outbox().at(-1)!.text),
  };
}

beforeAll(async () => {
  k = await makeKit({
    prefix: 'inx',
    app: { passwordRateLimit: { max: 1000, windowMs: 60_000 }, mail: { resetMinMs: 0 } },
  });
}, 600_000);
beforeEach(async () => {
  await k.db.invitation.deleteMany({ where: { organizationId: { in: [k.ids.org, k.ids.other] } } });
  await k.db.user.deleteMany({ where: { login: { startsWith: 'inx-new-' } } });
  outbox().length = 0;
});
afterAll(async () => {
  await k.db.user.deleteMany({ where: { login: { startsWith: 'inx-new-' } } });
  await k.close();
});

describe('invitation lifetime on the exact boundary', () => {
  it('is expired at expiresAt itself and valid one millisecond before it', async () => {
    const a = await invited();
    await k.db.invitation.update({
      where: { id: a.id },
      data: { expiresAt: new Date(k.clock.now()) },
    });
    const late = await accept(acceptBody(a.token));
    expect([late.statusCode, errCode(late)]).toEqual([400, 'invalid_invitation']);

    const b = await invited();
    await k.db.invitation.update({
      where: { id: b.id },
      data: { expiresAt: new Date(k.clock.now() + 1) },
    });
    expect((await accept(acceptBody(b.token))).statusCode).toBe(201);
  });

  it('is issued for exactly seven days by the clock', async () => {
    const { id } = await invited();
    const row = await k.db.invitation.findUniqueOrThrow({ where: { id } });
    expect(row.expiresAt.getTime()).toBe(k.clock.now() + 7 * DAY);
  });

  it('shows "expired" in the list exactly at the boundary', async () => {
    const { id } = await invited();
    await k.db.invitation.update({ where: { id }, data: { expiresAt: new Date(k.clock.now()) } });
    const list = (await k.call('GET', '/api/invitations', 'admin')).json() as {
      items: { id: string; status: string }[];
    };
    expect(list.items.find((i) => i.id === id)?.status).toBe('expired');
  });
});

describe('hostile e-mail addresses', () => {
  it.each([
    ['CRLF header injection', 'a@example.org\r\nBcc: evil@example.org'],
    ['LF inside', 'a@exam\nple.org'],
    ['inner space', 'a b@example.org'],
    ['two addresses', 'a@example.org,b@example.org'],
    ['no domain dot', 'a@localhost'],
    [
      '255 characters',
      `${'a'.repeat(64)}@${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(58)}.org`,
    ],
    ['very long', `${'a'.repeat(5000)}@example.org`],
    ['empty', ''],
    ['null byte', 'a\u0000@example.org'],
    ['not a string', 12345],
  ])('refuses %s and sends nothing', async (_name, value) => {
    const res = await invite('admin', { email: value, role: 'viewer' });
    expect([400, 413], res.body).toContain(res.statusCode);
    expect(outbox()).toHaveLength(0);
    expect(await k.db.invitation.count({ where: { organizationId: k.ids.org } })).toBe(0);
  });

  it('keeps no line break in the recipient even when the CRLF is only trailing', async () => {
    const mail = email();
    const res = await invite('admin', { email: `\r\n ${mail.toUpperCase()}\r\n`, role: 'viewer' });
    // Either refused or normalised; in no case a raw line break reaches the transport.
    if (res.statusCode === 201) {
      expect(outbox()[0]!.to).toBe(mail);
    } else {
      expect(res.statusCode).toBe(400);
    }
    for (const m of outbox()) expect(m.to).not.toMatch(/[\r\n]/);
  });

  it('treats the same address in another letter case as the same address', async () => {
    const mail = email();
    expect((await invite('admin', { email: mail, role: 'viewer' })).statusCode).toBe(201);
    const again = await invite('admin2', { email: mail.toUpperCase(), role: 'viewer' });
    expect([again.statusCode, errCode(again)]).toEqual([409, 'invitation_exists']);
    expect(outbox()).toHaveLength(1);
  });

  it('accepts a normal international address in lower case without mangling it', async () => {
    const res = await invite('admin', { email: 'Тест@Example.org', role: 'viewer' });
    // Either refused (ASCII only) or stored lower case; never stored with capitals.
    if (res.statusCode === 201) {
      const row = await k.db.invitation.findFirstOrThrow({ where: { organizationId: k.ids.org } });
      expect(row.email).toBe(row.email.toLowerCase());
    } else {
      expect(res.statusCode).toBe(400);
    }
  });
});

describe('parallel invitations', () => {
  it('two simultaneous invitations to one address make exactly one invitation and one mail', async () => {
    const mail = email();
    const results = await Promise.all([
      invite('admin', { email: mail, role: 'viewer' }),
      invite('admin2', { email: mail, role: 'editor' }),
    ]);
    const codes = results.map((r) => r.statusCode).sort();
    expect(codes, results.map((r) => r.body).join('|')).toEqual([201, 409]);
    expect(await k.db.invitation.count({ where: { organizationId: k.ids.org, email: mail } })).toBe(
      1,
    );
    expect(outbox()).toHaveLength(1);
  });
});

describe('roles and clinics', () => {
  it('an administrator may invite and revoke an administrator, nobody may mint an owner', async () => {
    const { id } = await invited('admin');
    expect((await k.call('DELETE', `/api/invitations/${id}`, 'admin2')).statusCode).toBe(204);
    const owner = await invite('admin', { email: email(), role: 'owner' });
    expect(owner.statusCode).toBe(400);
  });

  it('a revoked invitation cannot be revoked into "used" and a second revoke stays harmless', async () => {
    const { id } = await invited();
    expect((await k.call('DELETE', `/api/invitations/${id}`, 'admin')).statusCode).toBe(204);
    const again = await k.call('DELETE', `/api/invitations/${id}`, 'admin');
    expect([204, 409]).toContain(again.statusCode);
    const row = await k.db.invitation.findUniqueOrThrow({ where: { id } });
    expect(row.usedAt).toBeNull();
    expect(row.revokedAt).not.toBeNull();
  });

  it('the admin of another clinic can neither see nor revoke it', async () => {
    const { id } = await invited();
    const list = (await k.call('GET', '/api/invitations', 'other')).json() as { items: unknown[] };
    expect(list.items).toHaveLength(0);
    expect((await k.call('DELETE', `/api/invitations/${id}`, 'other')).statusCode).toBe(404);
    expect((await k.db.invitation.findUniqueOrThrow({ where: { id } })).revokedAt).toBeNull();
  });

  it('an invitation of a role does not give a higher role at accept', async () => {
    const { token } = await invited('viewer');
    const login = `inx-new-${++seq}`;
    expect((await accept(acceptBody(token, { login, role: 'admin' }))).statusCode).toBe(400);
    expect((await accept(acceptBody(token, { login }))).statusCode).toBe(201);
    expect((await k.db.user.findUniqueOrThrow({ where: { login } })).role).toBe('viewer');
  });
});

describe('the public accept route', () => {
  it('never lets the token be cached or sent in Referer, on success and on failure', async () => {
    const { token } = await invited();
    for (const t of [token, 'A'.repeat(43)]) {
      const res = await accept(acceptBody(t));
      expect(res.headers['referrer-policy']).toBe('no-referrer');
      expect(res.headers['cache-control']).toBe('no-store');
    }
  });

  it('answers a token longer than the limit and a hostile body as 400 without touching users', async () => {
    const before = await k.db.user.count({ where: { organizationId: k.ids.org } });
    for (const token of ['A'.repeat(201), 'A'.repeat(100_000), '', 42]) {
      const res = await accept(acceptBody(token as string));
      expect([400, 413], String(token).slice(0, 10)).toContain(res.statusCode);
    }
    expect(await k.db.user.count({ where: { organizationId: k.ids.org } })).toBe(before);
  });

  it('does not put the token or the password into the server log', async () => {
    const { token } = await invited();
    const logsBefore = k.logs.length;
    await accept(acceptBody(token, { password: 'Very-Secret-Passw0rd-xyz' }));
    await accept(acceptBody(token, { password: 'Very-Secret-Passw0rd-xyz' }));
    const text = k.logs.slice(logsBefore).join('\n');
    expect(text).not.toContain(token);
    expect(text).not.toContain('Very-Secret-Passw0rd-xyz');
  });

  it('a taken login on the parallel accept of two invitations lets only one win', async () => {
    const a = await invited();
    const b = await invited();
    const login = `inx-new-${++seq}`;
    const res = await Promise.all([
      accept(acceptBody(a.token, { login })),
      accept(acceptBody(b.token, { login })),
    ]);
    expect(res.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    const loser = res.find((r) => r.statusCode === 409)!;
    expect(errCode(loser)).toBe('login_taken');
    // The losing invitation was not burnt by the refusal.
    const open = await k.db.invitation.count({
      where: { organizationId: k.ids.org, usedAt: null },
    });
    expect(open).toBe(1);
  });
});
