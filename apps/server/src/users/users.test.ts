// Users and passwords (SPEC 6.6.3): admin manages accounts, every user changes the own password.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { errCode, makeKit, ORIGIN, type Kit } from '../screens/test-kit.js';
import { verifyPassword } from '../auth/passwords.js';
import { resetPasswordByLogin } from './reset-password.js';

const OLD = 'correct horse battery staple'; // password of the kit users
const NEW = 'Another-Long-Passw0rd';

let k: Kit;
beforeAll(async () => {
  k = await makeKit({ prefix: 'usr', app: { passwordRateLimit: { max: 1000, windowMs: 60_000 } } });
}, 600_000);
afterAll(async () => {
  await k.close();
});

let seq = 0;
const newLogin = () => `usr-new-${++seq}`;

/** Signs in and returns the cookie (or the error response). */
async function signIn(login: string, password: string) {
  const res = await k.app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { login, password },
    headers: { origin: ORIGIN },
  });
  const set = ([] as string[]).concat((res.headers['set-cookie'] as string | string[]) ?? [])[0];
  return { res, cookie: set?.split(';')[0] ?? '' };
}
const me = (cookie: string) =>
  k.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } });
const send = async (method: 'POST' | 'PUT', url: string, cookie: string, payload: object) => {
  const r = await k.app.inject({ method, url, payload, headers: { origin: ORIGIN, cookie } });
  await k.app.auditIdle();
  return r;
};

async function create(role: 'admin' | 'editor' | 'viewer' = 'editor', password = NEW) {
  const login = newLogin();
  const res = await k.call('POST', '/api/users', 'admin', { login, role, password, name: 'Н' });
  expect(res.statusCode, res.body).toBe(201);
  return { id: (res.json() as { id: string }).id, login };
}

const idOf = async (who: string) =>
  (await k.db.user.findUniqueOrThrow({ where: { login: `usr-${who}` } })).id;

beforeEach(async () => {
  await k.db.auditLog.deleteMany({ where: { organizationId: k.ids.org } });
});

describe('roles', () => {
  it('only the admin lists and changes users', async () => {
    const id = await idOf('viewer');
    for (const who of ['editor', 'viewer']) {
      expect((await k.call('GET', '/api/users', who)).statusCode).toBe(403);
      expect((await k.call('POST', '/api/users', who, {})).statusCode).toBe(403);
      expect((await k.call('PATCH', `/api/users/${id}`, who, {})).statusCode).toBe(403);
      expect((await k.call('PUT', `/api/users/${id}/password`, who, {})).statusCode).toBe(403);
      expect((await k.call('DELETE', `/api/users/${id}`, who)).statusCode).toBe(403);
    }
    expect((await k.call('GET', '/api/users')).statusCode).toBe(401);
  });
});

describe('list and create', () => {
  it('lists only the own organization and never a hash', async () => {
    const res = await k.call('GET', '/api/users', 'admin');
    expect(res.statusCode).toBe(200);
    const logins = (res.json() as { items: { login: string }[] }).items.map((u) => u.login);
    expect(logins).toContain('usr-editor');
    expect(logins).not.toContain('usr-other');
    expect(res.body).not.toMatch(/password|argon2/i);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('creates an argon2id account in the own organization that can sign in', async () => {
    const login = newLogin();
    const res = await k.call('POST', '/api/users', 'admin', {
      login: `  ${login.toUpperCase()} `,
      role: 'editor',
      password: NEW,
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({ login, role: 'editor', name: '', locked: false });
    const row = await k.db.user.findUniqueOrThrow({ where: { login } });
    expect(row.organizationId).toBe(k.ids.org);
    expect(row.passwordHash.startsWith('$argon2id$')).toBe(true);
    expect((await signIn(login, NEW)).res.statusCode).toBe(200);
    const log = await k.db.auditLog.findMany({
      where: { organizationId: k.ids.org, entity: 'user' },
    });
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ action: 'create', entityId: row.id });
    expect(JSON.stringify(log)).not.toContain(NEW);
    expect(JSON.stringify(log)).not.toContain('argon2');
    expect(k.logs.join('')).not.toContain(NEW);
  });

  it('refuses bad input, a short password and a taken login (also of another organization)', async () => {
    const ok = { login: newLogin(), role: 'viewer', password: NEW };
    for (const bad of [
      { ...ok, password: 'short-pw1' },
      { ...ok, password: ' '.repeat(12) },
      { ...ok, login: 'ab' },
      { ...ok, login: 'має пробіл' },
      { ...ok, role: 'owner' },
      { ...ok, organizationId: k.ids.other },
      { ...ok, login: 'same-as-login-1', password: 'same-as-login-1' },
    ]) {
      expect((await k.call('POST', '/api/users', 'admin', bad)).statusCode).toBe(400);
    }
    for (const login of ['usr-editor', 'usr-other']) {
      const r = await k.call('POST', '/api/users', 'admin', { ...ok, login });
      expect([r.statusCode, errCode(r)]).toEqual([409, 'login_taken']);
    }
  });
});

describe('reserved logins', () => {
  it('«system» and «server-cli» are journal actors: no account may take them', async () => {
    for (const login of ['system', ' Server-CLI ']) {
      const r = await k.call('POST', '/api/users', 'admin', {
        login,
        role: 'viewer',
        password: NEW,
      });
      expect([r.statusCode, errCode(r)]).toEqual([409, 'login_reserved']);
    }
    expect(await k.db.user.count({ where: { login: { in: ['system', 'server-cli'] } } })).toBe(0);
  });
});

describe('a password equal to the login', () => {
  it('is refused by the admin reset and by the owner CLI', async () => {
    const login = `usr-longlogin-${++seq}`;
    const made = await k.call('POST', '/api/users', 'admin', {
      login,
      role: 'viewer',
      password: NEW,
    });
    const { id } = made.json() as { id: string };
    const r = await k.call('PUT', `/api/users/${id}/password`, 'admin', {
      password: login.toUpperCase(),
    });
    expect([r.statusCode, errCode(r)]).toEqual([400, 'password_is_login']);
    await expect(resetPasswordByLogin(k.db, login, login)).rejects.toThrow(/login/i);
    expect((await signIn(login, NEW)).res.statusCode).toBe(200);
  });
});

describe('role change, reset, delete', () => {
  it('a role change ends the sessions of that user', async () => {
    const u = await create('editor');
    const s = await signIn(u.login, NEW);
    const res = await k.call('PATCH', `/api/users/${u.id}`, 'admin', { role: 'viewer' });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ role: 'viewer' });
    expect((await me(s.cookie)).statusCode).toBe(401);
    const log = await k.db.auditLog.findFirst({ where: { entityId: u.id, action: 'role_change' } });
    expect(log?.details).toMatchObject({ role: { from: 'editor', to: 'viewer' } });
  });

  it('a password reset ends the sessions, unlocks and replaces the password', async () => {
    const u = await create();
    const s = await signIn(u.login, NEW);
    await k.db.user.update({
      where: { id: u.id },
      data: { failedAttempts: 5, lockedUntil: new Date(Date.now() + 300_000) },
    });
    const res = await k.call('PUT', `/api/users/${u.id}/password`, 'admin', {
      password: 'Reset-By-Admin-1',
    });
    expect(res.statusCode, res.body).toBe(204);
    expect((await me(s.cookie)).statusCode).toBe(401);
    expect((await signIn(u.login, NEW)).res.statusCode).toBe(401);
    expect((await signIn(u.login, 'Reset-By-Admin-1')).res.statusCode).toBe(200);
    const log = await k.db.auditLog.findFirst({
      where: { entityId: u.id, action: 'password_reset' },
    });
    expect(log).toBeTruthy();
    expect(JSON.stringify(log)).not.toContain('Reset-By-Admin-1');
  });

  it('delete removes the account and its sessions', async () => {
    const u = await create();
    const s = await signIn(u.login, NEW);
    expect((await k.call('DELETE', `/api/users/${u.id}`, 'admin')).statusCode).toBe(204);
    expect((await me(s.cookie)).statusCode).toBe(401);
    expect((await signIn(u.login, NEW)).res.statusCode).toBe(401);
    expect(await k.db.auditLog.count({ where: { entityId: u.id, action: 'delete' } })).toBe(1);
  });

  it('the admin cannot delete, demote or reset themselves through the user routes', async () => {
    const self = await idOf('admin');
    const del = await k.call('DELETE', `/api/users/${self}`, 'admin');
    expect([del.statusCode, errCode(del)]).toEqual([409, 'self_delete']);
    const role = await k.call('PATCH', `/api/users/${self}`, 'admin', { role: 'viewer' });
    expect([role.statusCode, errCode(role)]).toEqual([409, 'self_role']);
    const pw = await k.call('PUT', `/api/users/${self}/password`, 'admin', { password: NEW });
    expect([pw.statusCode, errCode(pw)]).toEqual([409, 'self_password']);
  });

  it('users of another organization do not exist (404) and stay untouched', async () => {
    const foreign = await idOf('other');
    expect(
      (await k.call('PATCH', `/api/users/${foreign}`, 'admin', { role: 'viewer' })).statusCode,
    ).toBe(404);
    expect(
      (await k.call('PUT', `/api/users/${foreign}/password`, 'admin', { password: NEW }))
        .statusCode,
    ).toBe(404);
    expect((await k.call('DELETE', `/api/users/${foreign}`, 'admin')).statusCode).toBe(404);
    const row = await k.db.user.findUniqueOrThrow({ where: { id: foreign } });
    expect(row.role).toBe('admin');
    expect(await verifyPassword(row.passwordHash, OLD)).toBe(true);
  });

  it('two admins removing each other at once never leave the organization without an admin', async () => {
    const a = await create('admin');
    const b = await create('admin');
    // Only these two are admins for the duration of the race.
    const others = [await idOf('admin'), await idOf('admin2')];
    const [ca, cb] = [(await signIn(a.login, NEW)).cookie, (await signIn(b.login, NEW)).cookie];
    await k.db.user.updateMany({ where: { id: { in: others } }, data: { role: 'viewer' } });
    try {
      const del = (id: string, cookie: string) =>
        k.app.inject({
          method: 'DELETE',
          url: `/api/users/${id}`,
          headers: { origin: ORIGIN, cookie },
        });
      await Promise.all([del(b.id, ca), del(a.id, cb)]);
      await k.app.auditIdle();
      expect(await k.db.user.count({ where: { organizationId: k.ids.org, role: 'admin' } })).toBe(
        1,
      );
    } finally {
      await k.db.user.updateMany({ where: { id: { in: others } }, data: { role: 'admin' } });
      await k.db.user.deleteMany({ where: { id: { in: [a.id, b.id] } } });
    }
  });
});

describe('own password', () => {
  it('every role changes it with the current one; the other sessions end, this one stays', async () => {
    const u = await create('viewer');
    const first = await signIn(u.login, NEW);
    const second = await signIn(u.login, NEW);
    const res = await send('POST', '/api/account/password', first.cookie, {
      currentPassword: NEW,
      newPassword: 'Chosen-By-Myself-1',
    });
    expect(res.statusCode, res.body).toBe(204);
    // This device gets a NEW session; the token used until now is dead too (it may have leaked).
    const set = ([] as string[]).concat(res.headers['set-cookie'] as string | string[]);
    const renewed = set[set.length - 1]!;
    expect(renewed).toMatch(/HttpOnly/);
    expect(renewed.split(';')[0]).not.toBe(first.cookie);
    expect((await me(renewed.split(';')[0]!)).statusCode).toBe(200);
    expect((await me(first.cookie)).statusCode).toBe(401);
    expect((await me(second.cookie)).statusCode).toBe(401);
    expect(await k.db.session.count({ where: { userId: u.id } })).toBe(1); // only the new one
    expect((await signIn(u.login, 'Chosen-By-Myself-1')).res.statusCode).toBe(200);
    const log = await k.db.auditLog.findFirst({
      where: { userId: u.id, action: 'password_change' },
    });
    expect(log).toMatchObject({ entity: 'account', entityId: u.id });
    expect(JSON.stringify(log)).not.toContain('Chosen-By-Myself-1');
    expect(k.logs.join('')).not.toContain('Chosen-By-Myself-1');
  });

  it('a wrong current password is 400 (not a lost session); five of them lock', async () => {
    const u = await create();
    const s = await signIn(u.login, NEW);
    const wrong = { currentPassword: 'nope-nope-nope', newPassword: 'Chosen-By-Myself-1' };
    for (let i = 0; i < 4; i++) {
      const r = await send('POST', '/api/account/password', s.cookie, wrong);
      expect([r.statusCode, errCode(r)]).toEqual([400, 'wrong_password']);
    }
    expect((await send('POST', '/api/account/password', s.cookie, wrong)).statusCode).toBe(423);
    const right = await send('POST', '/api/account/password', s.cookie, {
      ...wrong,
      currentPassword: NEW,
    });
    expect(right.statusCode).toBe(423);
    expect((await me(s.cookie)).statusCode).toBe(200);
    // Every checked wrong password is journaled; the fifth one as the lock. No password inside.
    const rows = await k.db.auditLog.findMany({
      where: { userId: u.id, entity: 'account' },
      orderBy: { createdAt: 'asc' },
    });
    expect(rows.map((r) => r.action)).toEqual([
      ...Array<string>(4).fill('password_change_failed'),
      'password_change_locked',
    ]);
    expect(JSON.stringify(rows)).not.toContain('nope-nope-nope');
  });

  it('the new password must be long enough and different', async () => {
    const u = await create();
    const s = await signIn(u.login, NEW);
    for (const newPassword of ['short', NEW, u.login]) {
      const r = await send('POST', '/api/account/password', s.cookie, {
        currentPassword: NEW,
        newPassword,
      });
      expect(r.statusCode).toBe(400);
    }
  });
});

describe('server owner CLI', () => {
  it('sets the password, unlocks, ends every session and journals it', async () => {
    const u = await create();
    const s = await signIn(u.login, NEW);
    await resetPasswordByLogin(k.db, u.login.toUpperCase(), 'Owner-Reset-Pass-1');
    expect((await me(s.cookie)).statusCode).toBe(401);
    expect((await signIn(u.login, 'Owner-Reset-Pass-1')).res.statusCode).toBe(200);
    const log = await k.db.auditLog.findFirst({
      where: { entityId: u.id, action: 'password_reset' },
      orderBy: { createdAt: 'desc' },
    });
    expect(log).toMatchObject({ actor: 'server-cli', actorType: 'system' });
    expect(JSON.stringify(log)).not.toContain('Owner-Reset-Pass-1');
  });

  it('refuses an unknown login and a short password', async () => {
    await expect(resetPasswordByLogin(k.db, 'usr-nobody', NEW)).rejects.toThrow(/not found/i);
    await expect(resetPasswordByLogin(k.db, 'usr-editor', 'short')).rejects.toThrow(/10/);
  });
});

describe('rate limit of the password operations', () => {
  it('answers 429 past the limit', async () => {
    const limited = await makeKit({
      prefix: 'usrl',
      app: { passwordRateLimit: { max: 2, windowMs: 60_000 } },
    });
    try {
      const codes: number[] = [];
      for (let i = 0; i < 3; i++) {
        codes.push((await limited.call('POST', '/api/users', 'admin', {})).statusCode);
      }
      expect(codes).toEqual([400, 400, 429]);
    } finally {
      await limited.close();
    }
  }, 60_000);
});
