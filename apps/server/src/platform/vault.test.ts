import { describe, expect, it } from 'vitest';
import { createTotpVault } from './vault.js';

const SECRET = 'platform-key-secret-platform-key-secret-1';
const plain = Buffer.from('12345678901234567890');

describe('TOTP vault', () => {
  const vault = createTotpVault(SECRET);

  it('round-trips and never repeats a ciphertext', () => {
    const a = vault.encrypt('user-1', plain);
    expect(a).not.toBe(vault.encrypt('user-1', plain));
    expect(a).not.toContain(plain.toString('base64url'));
    expect(vault.decrypt('user-1', a)?.equals(plain)).toBe(true);
  });

  it('does not open for another user id (AAD), another secret or damaged data', () => {
    const stored = vault.encrypt('user-1', plain);
    expect(vault.decrypt('user-2', stored)).toBeNull();
    expect(createTotpVault(`${SECRET}x`).decrypt('user-1', stored)).toBeNull();
    const parts = stored.split('.');
    parts[3] = Buffer.alloc(20, 1).toString('base64url');
    expect(vault.decrypt('user-1', parts.join('.'))).toBeNull();
    parts[2] = Buffer.alloc(4).toString('base64url'); // truncated tag
    expect(vault.decrypt('user-1', parts.join('.'))).toBeNull();
    expect(vault.decrypt('user-1', 'garbage')).toBeNull();
    expect(vault.decrypt('user-1', '')).toBeNull();
  });
});
