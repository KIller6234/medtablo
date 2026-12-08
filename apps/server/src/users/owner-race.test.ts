// SECURITY P5: an administrator's password reset that races an ownership transfer to the same account
// must not set the new owner's password. The server owner's CLI stays exempt.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { errCode, makeKit, type Kit } from '../screens/test-kit.js';
import { resetPasswordByLogin } from './reset-password.js';

const during = vi.hoisted(() => ({ hash: undefined as undefined | (() => Promise<unknown>) }));
vi.mock('../auth/passwords.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../auth/passwords.js')>();
  return {
    ...real,
    hashPassword: async (password: string) => {
      const hash = await real.hashPassword(password);
      await during.hash?.();
      return hash;
    },
  };
});

let k: Kit;
let target: string;
const row = () => k.db.user.findUniqueOrThrow({ where: { id: target } });
const setRole = (role: 'owner' | 'admin') =>
  k.db.user.update({ where: { id: target }, data: { role } });

beforeAll(async () => {
  k = await makeKit({ prefix: 'race' });
  target = (await k.db.user.findUniqueOrThrow({ where: { login: 'race-admin2' } })).id;
  await k.login('admin');
}, 600_000);
afterAll(async () => {
  await k.close();
});

describe('password reset against an ownership transfer', () => {
  it('refuses when the account became the owner while the password was being hashed', async () => {
    const before = (await row()).passwordHash;
    during.hash = () => setRole('owner'); // between the first check and the write
    const res = await k.call('PUT', `/api/users/${target}/password`, 'admin', {
      password: 'Taken-Over-Passw0rd',
    });
    during.hash = undefined;
    expect(res.statusCode, res.body).toBe(409);
    expect(errCode(res)).toBe('owner_protected');
    expect((await row()).passwordHash).toBe(before);
  });

  it('the server CLI may still set the password of the owner', async () => {
    await setRole('owner');
    const before = (await row()).passwordHash;
    await resetPasswordByLogin(k.db, 'race-admin2', 'Way-Back-In-Passw0rd');
    expect((await row()).passwordHash).not.toBe(before);
  });
});
