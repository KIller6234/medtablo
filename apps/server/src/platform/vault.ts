// TOTP secrets at rest (ADR 0017): AES-256-GCM with a subkey of PLATFORM_KEY_SECRET (HKDF) and the
// platform user id as associated data, so a ciphertext copied to another user's row does not open.
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

const VERSION = 'v1';
const TAG_BYTES = 16;

export interface TotpVault {
  encrypt(userId: string, secret: Buffer): string;
  /** null for anything that does not open (wrong key, another user, damaged). */
  decrypt(userId: string, stored: string): Buffer | null;
}

export function createTotpVault(keySecret: string): TotpVault {
  const key = Buffer.from(
    hkdfSync('sha256', Buffer.from(keySecret, 'utf8'), 'medtablo-platform-v1', 'totp-secret', 32),
  );
  return {
    encrypt(userId, secret) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
      cipher.setAAD(Buffer.from(userId, 'utf8'));
      const data = Buffer.concat([cipher.update(secret), cipher.final()]);
      const parts = [iv, cipher.getAuthTag(), data].map((p) => p.toString('base64url'));
      return [VERSION, ...parts].join('.');
    },
    decrypt(userId, stored) {
      try {
        const [version, iv, tag, data, extra] = stored.split('.');
        if (version !== VERSION || !iv || !tag || !data || extra !== undefined) return null;
        const tagBytes = Buffer.from(tag, 'base64url');
        if (tagBytes.length !== TAG_BYTES) return null;
        const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'), {
          authTagLength: TAG_BYTES,
        });
        decipher.setAAD(Buffer.from(userId, 'utf8'));
        decipher.setAuthTag(tagBytes);
        return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]);
      } catch {
        return null;
      }
    },
  };
}
