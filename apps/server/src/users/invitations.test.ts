// Invitations of a clinic (P1.17, ADR 0022): the cabinet side and the public accept route.
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ConsoleTransport } from '../mail/index.js';
import { invalidateEntitlements } from '../platform/entitlements/index.js';
import { errCode, makeKit, ORIGIN, type Kit } from '../screens/test-kit.js';

const DAY = 86_400_000;
const PASSWORD = 'Another-Long-Passw0rd';
let k: Kit;
let seq = 0;
const outbox = () => (k.app.mailTransport as ConsoleTransport).outbox;
const tokenOf = (text: string) => /token=([A-Za-z0-9_-]+)/.exec(text)?.[1] ?? '';
const sha = (v: string) => createHash('sha256').update(v).digest('hex');
const email = () => `invitee-${++seq}@example.org`;

async function invite(who: string, body: object = { email: email(), role: 'editor' }) {
  return k.call('POST', '/api/invitations', who, body);
}
/** Invites and returns the id and the token read from the mail. */
async function invited(role = 'editor', mail = email()) {
  const res = await invite('admin', { email: mail, role });
  expect(res.statusCode, res.body).toBe(201);
  const token = tokenOf(outbox().at(-1)!.text);
  return { id: (res.json() as { invitation: { id: string } }).invitation.id, token, mail };
}
const accept = (body: object, origin: string | null = ORIGIN) =>
  k.app.inject({
    method: 'POST',
    url: '/api/auth/invitations/accept',
    payload: body,
    headers: origin ? { origin } : {},
  });
const body = (token: string, over: object = {}) => ({
  token,
  login: `inv-new-${++seq}`,
  name: 'Нова Людина',
  password: PASSWORD,
  ...over,
});
const users = () => k.db.user.count({ where: { organizationId: k.ids.org } });
const journal = (action: string) =>
  k.db.auditLog.findMany({ where: { organizationId: k.ids.org, action } });

beforeAll(async () => {
  k = await makeKit({
    prefix: 'inv',
    app: { passwordRateLimit: { max: 1000, windowMs: 60_000 }, mail: { resetMinMs: 0 } },
  });
}, 600_000);
beforeEach(async () => {
  await k.db.invitation.deleteMany({ where: { organizationId: { in: [k.ids.org, k.ids.other] } } });
  await k.db.auditLog.deleteMany({ where: { organizationId: k.ids.org } });
  await k.db.entitlement.deleteMany({ where: { organizationId: k.ids.org } });
  await k.db.user.deleteMany({ where: { login: { startsWith: 'inv-new-' } } });
  invalidateEntitlements(k.ids.org);
  outbox().length = 0;
});
afterAll(async () => {
  await k.db.user.deleteMany({ where: { login: { startsWith: 'inv-new-' } } });
  await k.close();
});

describe('creating an invitation', () => {
  it('stores only the hash, mails the link once and never returns the token', async () => {
    const mail = email();
    const res = await invite('admin', { email: ` ${mail.toUpperCase()} `, role: 'editor' });
    expect(res.statusCode, res.body).toBe(201);
    const issued = res.json() as {
      invitation: { id: string; email: string; role: string; status: string; expiresAt: string };
      delivery: string;
      devLink?: string;
    };
    expect(issued.delivery).toBe('sent');
    expect(issued.invitation).toMatchObject({ email: mail, role: 'editor', status: 'active' });

    expect(outbox()).toHaveLength(1);
    const message = outbox()[0]!;
    expect(message.to).toBe(mail);
    const token = tokenOf(message.text);
    expect(token).toHaveLength(43); // 32 random bytes
    expect(issued.devLink).toContain(`token=${token}`);
    expect(res.body).not.toContain(`"${token}"`);

    const row = await k.db.invitation.findUniqueOrThrow({ where: { id: issued.invitation.id } });
    expect(row.tokenHash).toBe(sha(token));
    expect(JSON.stringify(row)).not.toContain(token);
    expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBeLessThanOrEqual(7 * DAY);
    expect(row.invitedByUserId).not.toBeNull();
    expect(row.invitedByPlatformUserId).toBeNull();
  });

  it('journals it without the token and with a masked address', async () => {
    const mail = email();
    await invite('admin', { email: mail, role: 'viewer' });
    const rows = await journal('invitation.create');
    expect(rows).toHaveLength(1);
    const text = JSON.stringify(rows[0]);
    expect(text).not.toContain(mail);
    expect(text).not.toContain(tokenOf(outbox()[0]!.text));
    expect(rows[0]!.details).toMatchObject({ role: 'viewer' });
  });

  it('refuses bad input, the owner role and unknown keys', async () => {
    for (const payload of [
      {},
      { email: 'nope', role: 'editor' },
      { email: email(), role: 'owner' },
      { email: email(), role: 'root' },
      { email: email(), role: 'editor', organizationId: k.ids.other },
    ]) {
      const res = await invite('admin', payload);
      expect([JSON.stringify(payload), res.statusCode]).toEqual([JSON.stringify(payload), 400]);
    }
    expect(outbox()).toHaveLength(0);
  });

  it('is for administrators only', async () => {
    expect((await k.call('POST', '/api/invitations', undefined, {})).statusCode).toBe(401);
    for (const who of ['editor', 'viewer']) {
      expect((await invite(who)).statusCode).toBe(403);
      expect((await k.call('GET', '/api/invitations', who)).statusCode).toBe(403);
      expect((await k.call('DELETE', '/api/invitations/x', who)).statusCode).toBe(403);
    }
    expect(outbox()).toHaveLength(0);
  });

  it('refuses a second open invitation to the same address and a member', async () => {
    const mail = email();
    expect((await invite('admin', { email: mail, role: 'viewer' })).statusCode).toBe(201);
    const again = await invite('admin2', { email: mail, role: 'editor' });
    expect([again.statusCode, errCode(again)]).toEqual([409, 'invitation_exists']);

    await k.db.user.update({
      where: { login: 'inv-editor' },
      data: { email: 'member@example.org' },
    });
    const member = await invite('admin', { email: 'member@example.org', role: 'viewer' });
    expect([member.statusCode, errCode(member)]).toEqual([409, 'email_member']);
    await k.db.user.update({ where: { login: 'inv-editor' }, data: { email: null } });
  });

  it('a lapsed invitation does not block a new one to the same address', async () => {
    const { id, mail } = await invited();
    await k.db.invitation.update({
      where: { id },
      data: { expiresAt: new Date(k.clock.now() - 1000) },
    });
    expect((await invite('admin', { email: mail, role: 'editor' })).statusCode).toBe(201);
  });

  it('reports a failing transport and keeps the invitation', async () => {
    const transport = k.app.mailTransport;
    const real = transport.send.bind(transport);
    transport.send = async () => {
      throw new Error('smtp down');
    };
    try {
      const res = await invite('admin');
      expect(res.statusCode).toBe(201);
      expect((res.json() as { delivery: string }).delivery).toBe('failed');
      expect(await k.db.invitation.count({ where: { organizationId: k.ids.org } })).toBe(1);
    } finally {
      transport.send = real;
    }
  });
});

describe('list and revoke', () => {
  it('lists the own invitations with their status, never another clinic', async () => {
    const mine = await invited();
    const used = await invited();
    expect((await accept(body(used.token))).statusCode).toBe(201);
    await k.db.invitation.create({
      data: {
        organizationId: k.ids.other,
        email: 'foreign@example.org',
        role: 'viewer',
        tokenHash: sha('foreign-token'),
        expiresAt: new Date(k.clock.now() + DAY),
        invitedByUserId: 'x',
      },
    });
    const res = await k.call('GET', '/api/invitations', 'admin');
    expect(res.statusCode).toBe(200);
    const items = (res.json() as { items: { id: string; status: string; email: string }[] }).items;
    expect(items.map((i) => [i.id, i.status]).sort()).toEqual(
      [
        [mine.id, 'active'],
        [used.id, 'used'],
      ].sort(),
    );
    expect(res.body).not.toContain('foreign@example.org');
    expect(res.body).not.toContain('tokenHash');
  });

  it('shows a lapsed one as expired', async () => {
    const { id } = await invited();
    await k.db.invitation.update({
      where: { id },
      data: { expiresAt: new Date(k.clock.now() - 1) },
    });
    const items = (
      (await k.call('GET', '/api/invitations', 'admin')).json() as {
        items: { id: string; status: string }[];
      }
    ).items;
    expect(items.find((i) => i.id === id)?.status).toBe('expired');
  });

  it('revokes an open invitation, and its link stops working', async () => {
    const { id, token } = await invited();
    const before = await users();
    expect((await k.call('DELETE', `/api/invitations/${id}`, 'admin2')).statusCode).toBe(204);
    expect((await accept(body(token))).statusCode).toBe(400);
    expect(await users()).toBe(before);
    expect((await journal('invitation.revoke')).length).toBe(1);
  });

  it('cannot revoke a used invitation or one of another clinic', async () => {
    const used = await invited();
    expect((await accept(body(used.token))).statusCode).toBe(201);
    const res = await k.call('DELETE', `/api/invitations/${used.id}`, 'admin');
    expect([res.statusCode, errCode(res)]).toEqual([409, 'invitation_used']);

    const foreign = await k.db.invitation.create({
      data: {
        organizationId: k.ids.other,
        email: 'foreign2@example.org',
        role: 'viewer',
        tokenHash: sha('foreign-token-2'),
        expiresAt: new Date(k.clock.now() + DAY),
        invitedByUserId: 'x',
      },
    });
    const other = await k.call('DELETE', `/api/invitations/${foreign.id}`, 'admin');
    expect(other.statusCode).toBe(404);
    expect((await k.db.invitation.findUniqueOrThrow({ where: { id: foreign.id } })).revokedAt).toBe(
      null,
    );
    expect((await k.call('DELETE', '/api/invitations/missing', 'admin')).statusCode).toBe(404);
  });

  it('an administrator cannot revoke the owner invitation of the platform', async () => {
    const row = await k.db.invitation.create({
      data: {
        organizationId: k.ids.org,
        email: 'future-owner@example.org',
        role: 'owner',
        tokenHash: sha('owner-token'),
        expiresAt: new Date(k.clock.now() + DAY),
        invitedByPlatformUserId: 'staff',
      },
    });
    const res = await k.call('DELETE', `/api/invitations/${row.id}`, 'admin');
    expect(res.statusCode).toBe(403);
    expect((await k.db.invitation.findUniqueOrThrow({ where: { id: row.id } })).revokedAt).toBe(
      null,
    );
  });
});

describe('accepting', () => {
  it('creates the account with the invited role and address and uses the invitation up', async () => {
    const { token, mail, id } = await invited('viewer');
    const login = `inv-new-${++seq}`;
    const res = await accept(body(token, { login, name: 'Марія' }));
    expect(res.statusCode, res.body).toBe(201);
    const user = await k.db.user.findUniqueOrThrow({ where: { login } });
    expect(user).toMatchObject({
      organizationId: k.ids.org,
      role: 'viewer',
      email: mail,
      name: 'Марія',
    });
    expect(user.passwordHash).toMatch(/^\$argon2id\$/);
    expect((await k.db.invitation.findUniqueOrThrow({ where: { id } })).usedAt).not.toBeNull();
    // The new person signs in with the chosen password.
    const signIn = await k.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { login, password: PASSWORD },
      headers: { origin: ORIGIN },
    });
    expect(signIn.statusCode).toBe(200);

    const rows = await journal('invitation.accept');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actor: login, userId: user.id });
    expect(JSON.stringify(rows[0])).not.toContain(token);
    expect(JSON.stringify(rows[0])).not.toContain(mail);
  });

  it('a second use of the link fails', async () => {
    const { token } = await invited();
    expect((await accept(body(token))).statusCode).toBe(201);
    expect((await accept(body(token))).statusCode).toBe(400);
  });

  it('answers the same for an unknown, used, revoked, expired and malformed token', async () => {
    const used = await invited();
    await accept(body(used.token));
    const revoked = await invited();
    await k.call('DELETE', `/api/invitations/${revoked.id}`, 'admin');
    const lapsed = await invited();
    await k.db.invitation.update({
      where: { id: lapsed.id },
      data: { expiresAt: new Date(k.clock.now() - 1) },
    });
    const answers = new Set<string>();
    for (const token of [
      used.token,
      revoked.token,
      lapsed.token,
      'A'.repeat(43),
      'short',
      'with spaces and ünïcode',
    ]) {
      const res = await accept(body(token));
      expect(res.statusCode, token).toBe(400);
      answers.add(`${res.statusCode} ${res.body}`);
    }
    expect(answers.size).toBe(1);
    expect([...answers][0]).toContain('invalid_invitation');
  });

  it('expires after seven days by the clock', async () => {
    const { token } = await invited();
    k.clock.advance(7 * DAY + 1000);
    try {
      expect((await accept(body(token))).statusCode).toBe(400);
    } finally {
      k.clock.advance(-(7 * DAY + 1000));
    }
  });

  it('of an organization that was deleted fails like any other', async () => {
    const { token } = await invited();
    await k.db.organization.update({ where: { id: k.ids.org }, data: { deletedAt: new Date() } });
    try {
      expect((await accept(body(token))).statusCode).toBe(400);
    } finally {
      await k.db.organization.update({ where: { id: k.ids.org }, data: { deletedAt: null } });
    }
  });

  it('two parallel uses of one link create exactly one account', async () => {
    for (let round = 0; round < 3; round++) {
      const { token } = await invited();
      const before = await users();
      const results = await Promise.all([accept(body(token)), accept(body(token))]);
      expect(results.map((r) => r.statusCode).sort()).toEqual([201, 400]);
      expect(await users()).toBe(before + 1);
    }
  });

  it('applies the password policy and keeps the invitation open on a refusal', async () => {
    const { token } = await invited();
    const login = `inv-new-${++seq}`;
    for (const bad of [
      { password: 'short' },
      { password: login, login },
      { login: 'Not Valid!' },
      { extra: 1 },
    ]) {
      expect((await accept(body(token, bad))).statusCode).toBe(400);
    }
    expect((await accept(body(token))).statusCode).toBe(201);
  });

  it('refuses a taken or reserved login and leaves the invitation usable', async () => {
    const { token } = await invited();
    const taken = await accept(body(token, { login: 'inv-admin' }));
    expect([taken.statusCode, errCode(taken)]).toEqual([409, 'login_taken']);
    const reserved = await accept(body(token, { login: 'system' }));
    expect([reserved.statusCode, errCode(reserved)]).toEqual([409, 'login_reserved']);
    expect((await accept(body(token))).statusCode).toBe(201);
  });

  it('respects the user limit and does not burn the invitation', async () => {
    const { token } = await invited();
    const existing = await users();
    await k.db.entitlement.create({
      data: {
        organizationId: k.ids.org,
        productCode: 'medical',
        limits: { screens: 5, branches: 5, users: existing },
        startsAt: new Date(Date.now() - DAY),
        endsAt: new Date(Date.now() + DAY),
        status: 'active',
        createdBy: 'system',
      },
    });
    invalidateEntitlements(k.ids.org);
    const refused = await accept(body(token));
    expect([refused.statusCode, errCode(refused)]).toEqual([409, 'limit_reached']);
    expect(await users()).toBe(existing);

    await k.db.entitlement.deleteMany({ where: { organizationId: k.ids.org } });
    invalidateEntitlements(k.ids.org);
    expect((await accept(body(token))).statusCode).toBe(201);
  });

  it.each([
    ['suspended', 'access_suspended'],
    ['closed', 'access_closed'],
  ] as const)('a %s access refuses the accept and creates nobody', async (status, code) => {
    const { token } = await invited();
    const before = await users();
    await k.db.entitlement.create({
      data: {
        organizationId: k.ids.org,
        productCode: 'medical',
        limits: { screens: 5, branches: 5, users: 50 },
        startsAt: new Date(Date.now() - 2 * DAY),
        endsAt: new Date(Date.now() - DAY),
        status,
        createdBy: 'system',
      },
    });
    invalidateEntitlements(k.ids.org);
    const refused = await accept(body(token));
    expect([refused.statusCode, errCode(refused)]).toEqual([403, code]);
    expect(await users()).toBe(before);

    await k.db.entitlement.deleteMany({ where: { organizationId: k.ids.org } });
    invalidateEntitlements(k.ids.org);
    expect((await accept(body(token))).statusCode).toBe(201);
  });

  it('only the invitation decides the clinic, never the body', async () => {
    const { token } = await invited();
    const login = `inv-new-${++seq}`;
    const res = await accept(body(token, { login, organizationId: k.ids.other }));
    expect(res.statusCode).toBe(400); // strict body
    expect((await accept(body(token, { login }))).statusCode).toBe(201);
    expect((await k.db.user.findUniqueOrThrow({ where: { login } })).organizationId).toBe(
      k.ids.org,
    );
  });

  it('needs the Origin of the cabinet like every unsafe route', async () => {
    const { token } = await invited();
    const res = await accept(body(token), 'https://evil.example.org');
    expect([res.statusCode, errCode(res)]).toEqual([403, 'csrf_origin']);
    expect((await accept(body(token))).statusCode).toBe(201);
  });
});

describe('account e-mail', () => {
  it('can be given when an account is created by an administrator', async () => {
    const login = `inv-new-${++seq}`;
    const created = await k.call('POST', '/api/users', 'admin', {
      login,
      role: 'viewer',
      password: PASSWORD,
      email: 'Person@Example.org',
    });
    expect(created.statusCode, created.body).toBe(201);
    expect((created.json() as { email: string }).email).toBe('person@example.org');
  });

  it("refuses a login that is somebody's address, allows it as the own address", async () => {
    const foreign = await k.call('POST', '/api/users', 'admin', {
      login: `inv-new-${++seq}@example.org`,
      role: 'viewer',
      password: PASSWORD,
    });
    expect([foreign.statusCode, errCode(foreign)]).toEqual([409, 'login_reserved']);
    const own = `inv-new-${++seq}@example.org`;
    const ok = await k.call('POST', '/api/users', 'admin', {
      login: own,
      email: own,
      role: 'viewer',
      password: PASSWORD,
    });
    expect(ok.statusCode, ok.body).toBe(201);
    const { token } = await invited();
    const viaInvite = await accept(body(token, { login: 'inv-new-x@example.org' }));
    expect([viaInvite.statusCode, errCode(viaInvite)]).toEqual([409, 'login_reserved']);
  });
});

describe('invitations follow the person who sent them', () => {
  const makeAdmin = async (login: string) => {
    const hash = (await k.db.user.findUniqueOrThrow({ where: { login: 'inv-admin' } }))
      .passwordHash;
    return k.db.user.create({
      data: { organizationId: k.ids.org, login, passwordHash: hash, role: 'admin' },
    });
  };
  const signIn = async (login: string) => {
    const res = await k.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { login, password: 'correct horse battery staple' },
      headers: { origin: ORIGIN },
    });
    return ([] as string[]).concat(res.headers['set-cookie'] as string[])[0]!.split(';')[0]!;
  };
  const inviteAs = (cookie: string, role: string) =>
    k.app.inject({
      method: 'POST',
      url: '/api/invitations',
      payload: { email: email(), role },
      headers: { origin: ORIGIN, cookie },
    });

  it('deleting the inviter revokes their open invitations', async () => {
    await makeAdmin('inv-new-boss1');
    const cookie = await signIn('inv-new-boss1');
    expect((await inviteAs(cookie, 'editor')).statusCode).toBe(201);
    const { token } = { token: tokenOf(outbox().at(-1)!.text) };
    const id = (await k.db.user.findUniqueOrThrow({ where: { login: 'inv-new-boss1' } })).id;
    expect((await k.call('DELETE', `/api/users/${id}`, 'admin')).statusCode).toBe(204);
    expect(await k.db.invitation.count({ where: { invitedByUserId: id, revokedAt: null } })).toBe(
      0,
    );
    const late = await accept(body(token));
    expect([late.statusCode, errCode(late)]).toEqual([400, 'invalid_invitation']);
  });

  it('demoting the inviter revokes only what the new role could not have sent', async () => {
    const user = await makeAdmin('inv-new-boss2');
    const cookie = await signIn('inv-new-boss2');
    expect((await inviteAs(cookie, 'admin')).statusCode).toBe(201);
    expect((await inviteAs(cookie, 'editor')).statusCode).toBe(201);
    expect(
      (await k.call('PATCH', `/api/users/${user.id}`, 'admin2', { role: 'editor' })).statusCode,
    ).toBe(200);
    const rows = await k.db.invitation.findMany({ where: { invitedByUserId: user.id } });
    expect(rows.map((r) => [r.role, r.revokedAt !== null]).sort()).toEqual([
      ['admin', true],
      ['editor', false],
    ]);
  });

  it('accept re-checks the inviter, even if nothing revoked the invitation', async () => {
    const user = await makeAdmin('inv-new-boss3');
    const cookie = await signIn('inv-new-boss3');
    expect((await inviteAs(cookie, 'admin')).statusCode).toBe(201);
    const token = tokenOf(outbox().at(-1)!.text);
    await k.db.user.update({ where: { id: user.id }, data: { role: 'viewer' } });
    const before = await users();
    const res = await accept(body(token));
    expect([res.statusCode, errCode(res)]).toEqual([400, 'invalid_invitation']);
    expect(await users()).toBe(before);
    await k.db.user.delete({ where: { id: user.id } });
    expect((await accept(body(token))).statusCode).toBe(400);
  });
});

describe('limits of invitations', () => {
  const row = (n: number, over: object = {}) => ({
    organizationId: '',
    email: `bulk-${n}@example.org`,
    role: 'viewer' as const,
    tokenHash: sha(`bulk-${n}-${seq}-${Date.now()}`),
    expiresAt: new Date(k.clock.now() + DAY),
    invitedByUserId: 'someone',
    ...over,
  });

  it('allows 30 new invitations an hour per clinic, then 429', async () => {
    await k.db.invitation.createMany({
      data: Array.from({ length: 30 }, (_, i) => ({
        ...row(i),
        organizationId: k.ids.org,
        createdAt: new Date(k.clock.now()),
      })),
    });
    const res = await invite('admin');
    expect([res.statusCode, errCode(res)]).toEqual([429, 'invitation_rate_limited']);
  });

  it('allows 50 open invitations at most, 409 after that', async () => {
    const old = new Date(k.clock.now() - 2 * 3_600_000);
    await k.db.invitation.createMany({
      data: Array.from({ length: 50 }, (_, i) => ({
        ...row(i),
        organizationId: k.ids.org,
        createdAt: old,
      })),
    });
    const res = await invite('admin');
    expect([res.statusCode, errCode(res)]).toEqual([409, 'too_many_invitations']);
  });

  it('allows three invitations a day to one address, from any clinic', async () => {
    const mail = email();
    for (let i = 0; i < 3; i++) {
      const res = await invite('admin', { email: mail, role: 'viewer' });
      expect(res.statusCode, res.body).toBe(201);
      const id = (res.json() as { invitation: { id: string } }).invitation.id;
      expect((await k.call('DELETE', `/api/invitations/${id}`, 'admin')).statusCode).toBe(204);
    }
    const res = await invite('admin', { email: mail, role: 'viewer' });
    expect([res.statusCode, errCode(res)]).toEqual([429, 'invitation_recipient_limited']);
    expect(await k.db.invitation.count({ where: { email: mail, revokedAt: null } })).toBe(0);
  });

  it('says who invites, by name or login and never by address', async () => {
    await k.db.user.update({
      where: { login: 'inv-admin' },
      data: { name: 'Олена Адміністраторка' },
    });
    await k.db.user.update({
      where: { login: 'inv-admin' },
      data: { email: 'inviter@secret.org' },
    });
    try {
      await invite('admin');
      const text = outbox().at(-1)!.text;
      expect(text).toContain('Олена Адміністраторка запрошує');
      expect(text).not.toContain('inviter@secret.org');
    } finally {
      await k.db.user.update({ where: { login: 'inv-admin' }, data: { name: '', email: null } });
    }
  });
});

describe('delivery without a mail server in production', () => {
  it('says the mail was NOT sent, and keeps the invitation', async () => {
    const prodKit = await makeKit({
      prefix: 'invp',
      app: {
        passwordRateLimit: { max: 1000, windowMs: 60_000 },
        mail: {
          resetMinMs: 0,
          transport: new ConsoleTransport({
            isProduction: true,
            log: { info: () => undefined, warn: () => undefined, error: () => undefined },
          }),
        },
      },
    });
    try {
      const res = await prodKit.call('POST', '/api/invitations', 'admin', {
        email: 'someone@example.org',
        role: 'editor',
      });
      expect(res.statusCode, res.body).toBe(201);
      expect((res.json() as { delivery: string }).delivery).toBe('failed');
      expect(
        await prodKit.db.invitation.count({ where: { organizationId: prodKit.ids.org } }),
      ).toBe(1);
    } finally {
      await prodKit.close();
    }
  });
});

describe('rate limit of the public accept route', () => {
  it('limits guesses per address', async () => {
    const k2 = await makeKit({
      prefix: 'inv2',
      app: {
        mail: { resetMinMs: 0 },
        auth: {
          loginRateLimit: { max: 6, timeWindowMs: 60_000 },
          authRateLimit: { max: 1000, timeWindowMs: 60_000 },
        },
      },
    });
    try {
      const codes: number[] = [];
      for (let i = 0; i < 7; i++) {
        const res = await k2.app.inject({
          method: 'POST',
          url: '/api/auth/invitations/accept',
          payload: body('A'.repeat(43)),
          headers: { origin: ORIGIN },
          remoteAddress: '203.0.113.50',
        });
        codes.push(res.statusCode);
      }
      expect(codes).toEqual([400, 400, 400, 400, 400, 400, 429]);
    } finally {
      await k2.close();
    }
  });
});
