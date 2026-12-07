import { describe, expect, it } from 'vitest';
import { createKeyVault } from './vault.js';

const SECRET = 'x'.repeat(40);
describe('key vault', () => {
  const v = createKeyVault(SECRET);
  it('round trips and never stores the plain text', () => {
    const blob = v.encrypt('org1', 'my-api-key-123');
    expect(blob).not.toContain('my-api-key');
    expect(v.decrypt('org1', blob)).toBe('my-api-key-123');
  });
  it('uses a fresh IV: the same key encrypts differently', () => {
    expect(v.encrypt('o', 'k1234567')).not.toBe(v.encrypt('o', 'k1234567'));
  });
  it('does not open for another organization, another secret, or a damaged value', () => {
    const blob = v.encrypt('org1', 'my-api-key-123');
    expect(v.decrypt('org2', blob)).toBeNull();
    expect(createKeyVault('y'.repeat(40)).decrypt('org1', blob)).toBeNull();
    const parts = blob.split('.');
    parts[4] = parts[4]!.slice(0, -2) + (parts[4]!.endsWith('AA') ? 'BB' : 'AA');
    expect(v.decrypt('org1', parts.join('.'))).toBeNull();
    for (const junk of ['', 'v1', 'v1...', 'v2.a.b.c', 'a.b.c.d.e', '💥'])
      expect(v.decrypt('org1', junk), junk).toBeNull();
  });
  it('refuses a shortened GCM tag (4, 8, 12 bytes)', () => {
    const blob = v.encrypt('org1', 'my-api-key-123').split('.');
    for (const n of [4, 8, 12, 15]) {
      const tag = Buffer.from(blob[3]!, 'base64url').subarray(0, n).toString('base64url');
      expect(
        v.decrypt('org1', [blob[0], blob[1], blob[2], tag, blob[4]].join('.')),
        String(n),
      ).toBeNull();
    }
  });
  it('rotation: the previous secret still opens old values, which are no longer current', () => {
    const old = createKeyVault('o'.repeat(40));
    const blob = old.encrypt('org1', 'my-api-key-123');
    const rotated = createKeyVault('n'.repeat(40), 'o'.repeat(40));
    expect(rotated.decrypt('org1', blob)).toBe('my-api-key-123');
    expect(rotated.isCurrent(blob)).toBe(false);
    const fresh = rotated.encrypt('org1', 'my-api-key-123');
    expect(rotated.isCurrent(fresh)).toBe(true);
    // without the previous secret the old value is lost (the admin enters the key again)
    expect(createKeyVault('n'.repeat(40)).decrypt('org1', blob)).toBeNull();
  });
  it('without a secret nothing is available and nothing opens', () => {
    const none = createKeyVault(undefined);
    expect(none.available).toBe(false);
    expect(() => none.encrypt('o', 'k')).toThrow();
    expect(none.decrypt('o', v.encrypt('o', 'k1234567'))).toBeNull();
  });
});
