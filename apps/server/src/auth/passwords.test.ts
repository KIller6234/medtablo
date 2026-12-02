import { describe, expect, it } from 'vitest';
import { hashPassword, verifyAgainstDummy, verifyPassword } from './passwords.js';

describe('passwords', () => {
  it('hashes with argon2id using the agreed parameters', async () => {
    const hash = await hashPassword('correct horse battery staple');
    expect(hash.startsWith('$argon2id$')).toBe(true);
    expect(hash).toContain('m=19456,t=2,p=1');
  });

  it('salts: the same password gives different hashes, both verify', async () => {
    const [a, b] = await Promise.all([
      hashPassword('same-password-1'),
      hashPassword('same-password-1'),
    ]);
    expect(a).not.toBe(b);
    expect(await verifyPassword(a, 'same-password-1')).toBe(true);
    expect(await verifyPassword(b, 'same-password-1')).toBe(true);
  });

  it('rejects a wrong password', async () => {
    const hash = await hashPassword('right-password-1');
    expect(await verifyPassword(hash, 'wrong-password-1')).toBe(false);
  });

  it('returns false (does not throw) for a malformed or empty hash', async () => {
    for (const bad of ['', 'not-a-hash', '$argon2id$garbage', '$argon2id$v=19$m=1,t=1,p=1$x$y']) {
      await expect(verifyPassword(bad, 'whatever-1')).resolves.toBe(false);
    }
  });

  it('verifyAgainstDummy resolves without a result or error', async () => {
    await expect(verifyAgainstDummy('anything')).resolves.toBeUndefined();
  });
});
