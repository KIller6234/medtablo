// The clinic owner (ADR 0018): every administrator permission, cannot be deleted, demoted or taken
// over by an administrator, and only the owner transfers the ownership.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { errCode, makeKit, type Kit } from '../screens/test-kit.js';
import { forOrganization, NOOP_HOOKS } from '../tenant.js';
import { deleteUser } from './service.js';

let k: Kit;
const ids: Record<string, string> = {};

const role = async (who: string) =>
  (await k.db.user.findUniqueOrThrow({ where: { id: ids[who]! } })).role;
const setRole = (who: string, value: 'owner' | 'admin' | 'editor' | 'viewer') =>
  k.db.user.update({ where: { id: ids[who]! }, data: { role: value } });
const transfer = (to: string, who?: string) =>
  k.call('POST', `/api/users/${ids[to] ?? to}/transfer-ownership`, who);

beforeAll(async () => {
  k = await makeKit({ prefix: 'own', app: { passwordRateLimit: { max: 1000, windowMs: 60_000 } } });
  for (const who of ['admin', 'admin2', 'editor', 'viewer', 'other']) {
    ids[who] = (await k.db.user.findUniqueOrThrow({ where: { login: `own-${who}` } })).id;
  }
}, 600_000);
afterAll(async () => {
  await k.close();
});

// `admin` is the owner here; the kit keeps the sign-in key.
beforeEach(async () => {
  await k.db.user.updateMany({
    where: { organizationId: k.ids.org, role: 'owner' },
    data: { role: 'admin' },
  });
  await setRole('admin', 'owner');
  await setRole('admin2', 'admin');
  await k.login('admin');
  await k.login('admin2');
});

describe('permissions of the owner', () => {
  it('signs in as owner and passes every administrator-only route', async () => {
    const me = await k.call('GET', '/api/auth/me', 'admin');
    expect(me.json()).toMatchObject({ user: { role: 'owner' } });
    for (const url of ['/api/users', '/api/audit']) {
      expect((await k.call('GET', url, 'admin')).statusCode, url).toBe(200);
    }
    const put = await k.call('PUT', '/api/appearance', 'admin', {
      theme: 'green',
      largeText: false,
    });
    expect(put.statusCode, put.body).toBe(200);
    const created = await k.call('POST', '/api/users', 'admin', {
      login: 'own-new',
      role: 'admin',
      password: 'Another-Long-Passw0rd',
    });
    expect(created.statusCode, created.body).toBe(201);
    await k.db.user.delete({ where: { login: 'own-new' } });
  });

  it('is never given out by creating a user or changing a role', async () => {
    const created = await k.call('POST', '/api/users', 'admin', {
      login: 'own-second',
      role: 'owner',
      password: 'Another-Long-Passw0rd',
    });
    expect(created.statusCode).toBe(400);
    for (const who of ['admin', 'admin2']) {
      const patched = await k.call('PATCH', `/api/users/${ids.editor}`, who, { role: 'owner' });
      expect(patched.statusCode).toBe(400);
    }
    expect(await role('editor')).toBe('editor');
  });
});

describe('the owner is protected from administrators', () => {
  it('cannot be demoted, deleted or given another password', async () => {
    const hash = async () =>
      (await k.db.user.findUniqueOrThrow({ where: { id: ids.admin! } })).passwordHash;
    const before = await hash();
    for (const res of [
      await k.call('PATCH', `/api/users/${ids.admin}`, 'admin2', { role: 'admin' }),
      await k.call('PATCH', `/api/users/${ids.admin}`, 'admin2', { role: 'viewer' }),
      await k.call('DELETE', `/api/users/${ids.admin}`, 'admin2'),
      await k.call('PUT', `/api/users/${ids.admin}/password`, 'admin2', {
        password: 'Taken-Over-Passw0rd',
      }),
    ]) {
      expect(res.statusCode, res.body).toBe(409);
      expect(errCode(res)).toBe('owner_protected');
    }
    expect(await role('admin')).toBe('owner');
    expect(await hash()).toBe(before);
    expect((await k.call('GET', '/api/auth/me', 'admin')).statusCode).toBe(200);
  });

  it('counts as an administrator, so the other administrators may all go', async () => {
    const res = await k.call('PATCH', `/api/users/${ids.admin2}`, 'admin', { role: 'viewer' });
    expect(res.statusCode, res.body).toBe(200);
  });

  it('without an owner the last administrator still stays', async () => {
    await setRole('admin', 'editor');
    // admin2 is the only administrator left and the route refuses self-deletion anyway.
    await expect(
      deleteUser(forOrganization(k.db, k.ids.org, NOOP_HOOKS), ids.admin2!),
    ).rejects.toMatchObject({ code: 'last_admin' });
  });
});

describe('transfer of ownership', () => {
  it('moves it to an administrator; the previous owner becomes an administrator', async () => {
    await k.db.auditLog.deleteMany({ where: { organizationId: k.ids.org } });
    const res = await transfer('admin2', 'admin');
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ id: ids.admin2, role: 'owner' });
    expect(await role('admin')).toBe('admin');
    expect(await role('admin2')).toBe('owner');
    // The new owner signs in again, the previous one stays signed in as administrator.
    expect((await k.call('GET', '/api/auth/me', 'admin2')).statusCode).toBe(401);
    expect((await k.call('GET', '/api/auth/me', 'admin')).json()).toMatchObject({
      user: { role: 'admin' },
    });
    const rows = await k.db.auditLog.findMany({
      where: { organizationId: k.ids.org, action: 'ownership_transfer' },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actor: 'own-admin',
      entity: 'user',
      entityId: ids.admin2,
      details: expect.objectContaining({ login: 'own-admin2' }),
    });
  });

  it('is refused to everybody but the owner', async () => {
    for (const who of ['admin2', 'editor', 'viewer']) {
      expect((await transfer('admin2', who)).statusCode, who).toBe(403);
    }
    expect((await transfer('admin2')).statusCode).toBe(401);
    expect(await role('admin')).toBe('owner');
  });

  it('goes only to an administrator of the own organization', async () => {
    for (const to of ['editor', 'viewer']) {
      const res = await transfer(to, 'admin');
      expect(res.statusCode, to).toBe(409);
      expect(errCode(res)).toBe('not_admin');
    }
    expect(errCode(await transfer('admin', 'admin'))).toBe('not_admin');
    for (const to of ['other', 'no-such-user']) {
      expect((await transfer(to, 'admin')).statusCode, to).toBe(404);
    }
    expect(await role('admin')).toBe('owner');
    expect(await role('other')).toBe('admin');
  });

  it('two transfers at once leave exactly one owner', async () => {
    await setRole('editor', 'admin');
    try {
      const results = await Promise.all([transfer('admin2', 'admin'), transfer('editor', 'admin')]);
      expect(results.filter((r) => r.statusCode === 200)).toHaveLength(1);
      expect(await k.db.user.count({ where: { organizationId: k.ids.org, role: 'owner' } })).toBe(
        1,
      );
    } finally {
      await k.db.user.update({ where: { id: ids.editor! }, data: { role: 'editor' } });
    }
  });
});
