// СА-12 (ADR 0048): the encryption of the platform secrets at rest.
//
// AES-256-GCM with a master key from the environment (PLATFORM_SECRETS_KEY, base64 of 32 bytes).
// A stored value is `s1.<key id>.<nonce>.<ciphertext+tag>` (base64url parts). The name of the setting
// is the associated data, so a value copied from one key to another does not open. The key id is a
// short fingerprint of the key: it says which key sealed the value (rotation), and carries nothing
// that helps to find the key.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

const VERSION = 's1';
const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const AAD_PREFIX = 'medtablo/platform-setting/v1/';

/** Base64 (standard or url alphabet) of exactly 32 bytes; null for anything else. */
export function parseMasterKey(text: string): Buffer | null {
  const v = text.trim();
  if (!/^(?:[A-Za-z0-9+/]{43}=|[A-Za-z0-9_-]{43}=?)$/.test(v)) return null;
  const key = Buffer.from(v, /[-_]/.test(v) ? 'base64url' : 'base64');
  return key.length === KEY_BYTES ? key : null;
}

const keyId = (key: Buffer): string =>
  createHash('sha256').update('medtablo-key-id').update(key).digest('hex').slice(0, 8);

export interface SecretBox {
  /** Id of the current key (a fingerprint, not secret). */
  readonly keyId: string;
  encrypt(name: string, plain: string): string;
  /** null for anything that does not open: another name, another key, damaged, cut. */
  decrypt(name: string, stored: string): string | null;
  /** True when the value was sealed by a key other than the current one. */
  needsRotation(stored: string): boolean;
}

export function createSecretBox(keys: {
  current: Buffer;
  previous?: readonly Buffer[];
}): SecretBox {
  const all = [keys.current, ...(keys.previous ?? [])];
  for (const k of all) {
    if (k.length !== KEY_BYTES) throw new Error(`the master key must be ${KEY_BYTES} bytes`);
  }
  const byId = new Map(all.map((k) => [keyId(k), k] as const));
  const current = keyId(keys.current);

  const parse = (stored: string) => {
    const parts = stored.split('.');
    if (parts.length !== 4 || parts[0] !== VERSION) return null;
    return { kid: parts[1]!, nonce: parts[2]!, data: parts[3]! };
  };

  const box: SecretBox = {
    keyId: current,
    encrypt(name, plain) {
      const nonce = randomBytes(NONCE_BYTES);
      const cipher = createCipheriv('aes-256-gcm', keys.current, nonce, {
        authTagLength: TAG_BYTES,
      });
      cipher.setAAD(Buffer.from(AAD_PREFIX + name, 'utf8'));
      const data = Buffer.concat([
        cipher.update(plain, 'utf8'),
        cipher.final(),
        cipher.getAuthTag(),
      ]);
      return [VERSION, current, nonce.toString('base64url'), data.toString('base64url')].join('.');
    },
    decrypt(name, stored) {
      try {
        const p = parse(stored);
        const key = p && byId.get(p.kid);
        if (!p || !key) return null;
        const nonce = Buffer.from(p.nonce, 'base64url');
        const data = Buffer.from(p.data, 'base64url');
        if (nonce.length !== NONCE_BYTES || data.length < TAG_BYTES) return null;
        const decipher = createDecipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_BYTES });
        decipher.setAAD(Buffer.from(AAD_PREFIX + name, 'utf8'));
        decipher.setAuthTag(data.subarray(data.length - TAG_BYTES));
        return Buffer.concat([
          decipher.update(data.subarray(0, data.length - TAG_BYTES)),
          decipher.final(),
        ]).toString('utf8');
      } catch {
        return null;
      }
    },
    needsRotation(stored) {
      const p = parse(stored);
      return p !== null && p.kid !== current;
    },
  };
  // Nothing of the keys is printed or serialised by accident.
  Object.defineProperty(box, 'toJSON', { value: () => ({ keyId: current }), enumerable: false });
  return box;
}
