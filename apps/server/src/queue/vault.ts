// Encryption at rest of the queue API keys (ADR 0014 decision 2): AES-256-GCM (16-byte tag, checked
// on decryption), a subkey derived from a secret of the environment (HKDF), the organization id as
// associated data so a ciphertext copied into another organization's row does not open. Every value
// carries the id of the secret it was made with, so a rotation works: set the new QUEUE_KEY_SECRET
// and keep the old one as QUEUE_KEY_SECRET_PREVIOUS; old values still open, and the settings save
// re-encrypts them with the current secret (`isCurrent`). The plain key exists only in memory.
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';

const VERSION = 'v2';
const TAG_BYTES = 16;

export interface KeyVault {
  /** false = no secret configured: nothing can be stored (reading old values is impossible too). */
  available: boolean;
  encrypt(organizationId: string, plain: string): string;
  /** null for anything that does not open (wrong secret, another organization, damaged). */
  decrypt(organizationId: string, stored: string): string | null;
  /** True when the value was made with the CURRENT secret (false = re-encrypt on the next save). */
  isCurrent(stored: string): boolean;
}

interface Material {
  id: string;
  key: Buffer;
}
const material = (secret: string): Material => ({
  // A public fingerprint of the secret (8 hex characters of a hash): says which secret, reveals nothing.
  id: createHash('sha256').update('kid:').update(secret).digest('hex').slice(0, 8),
  key: Buffer.from(
    hkdfSync('sha256', Buffer.from(secret, 'utf8'), 'medtablo-queue-key-v1', 'queue-api-key', 32),
  ),
});

export function createKeyVault(secret: string | undefined, previous?: string): KeyVault {
  if (!secret) {
    return {
      available: false,
      encrypt() {
        throw new Error('QUEUE_KEY_SECRET is not configured');
      },
      decrypt: () => null,
      isCurrent: () => false,
    };
  }
  const current = material(secret);
  const byId = new Map<string, Material>([[current.id, current]]);
  if (previous) {
    const p = material(previous);
    byId.set(p.id, p);
  }
  return {
    available: true,
    encrypt(organizationId, plain) {
      const iv = randomBytes(12);
      const c = createCipheriv('aes-256-gcm', current.key, iv, { authTagLength: TAG_BYTES });
      c.setAAD(Buffer.from(organizationId, 'utf8'));
      const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
      return [VERSION, current.id, iv, c.getAuthTag(), ct]
        .map((p) => (typeof p === 'string' ? p : p.toString('base64url')))
        .join('.');
    },
    decrypt(organizationId, stored) {
      try {
        const [v, kid, iv, tag, ct, extra] = stored.split('.');
        if (v !== VERSION || !kid || !iv || !tag || ct === undefined || extra !== undefined)
          return null;
        const m = byId.get(kid);
        if (!m) return null;
        const tagBytes = Buffer.from(tag, 'base64url');
        if (tagBytes.length !== TAG_BYTES) return null;
        const d = createDecipheriv('aes-256-gcm', m.key, Buffer.from(iv, 'base64url'), {
          authTagLength: TAG_BYTES,
        });
        d.setAAD(Buffer.from(organizationId, 'utf8'));
        d.setAuthTag(tagBytes);
        return Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]).toString('utf8');
      } catch {
        return null;
      }
    },
    isCurrent: (stored) => stored.split('.')[1] === current.id,
  };
}
