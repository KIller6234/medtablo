// СА-12 (ADR 0048): PLATFORM_SECRETS_KEY in the configuration.
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../config.js';

const SESSION = 'session-secret-session-secret-session-123';
const prod = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgresql://x:y@127.0.0.1:1/z',
  SESSION_SECRET: SESSION,
  PUBLIC_URL: 'https://app.example.org',
};

describe('PLATFORM_SECRETS_KEY', () => {
  it('production without it has no key: secrets cannot be saved, and the server still starts', () => {
    const c = loadConfig(prod);
    expect(c.platformSecretsKey).toBeUndefined();
    expect(c.platformSecretsKeyPrevious).toBeUndefined();
  });

  it('takes base64 of 32 bytes, and the previous one for a rotation', () => {
    const key = randomBytes(32);
    const previous = randomBytes(32);
    const c = loadConfig({
      ...prod,
      PLATFORM_SECRETS_KEY: key.toString('base64'),
      PLATFORM_SECRETS_KEY_PREVIOUS: previous.toString('base64'),
    });
    expect(c.platformSecretsKey?.equals(key)).toBe(true);
    expect(c.platformSecretsKeyPrevious?.equals(previous)).toBe(true);
  });

  it('refuses a key of another size or alphabet without printing it', () => {
    const bad = 'not a valid key, but it looks secret: 0123456789';
    for (const name of ['PLATFORM_SECRETS_KEY', 'PLATFORM_SECRETS_KEY_PREVIOUS']) {
      let message = '';
      try {
        loadConfig({ ...prod, [name]: bad });
      } catch (err) {
        message = (err as Error).message;
      }
      expect(message, name).toContain(name);
      expect(message).not.toContain(bad);
    }
    expect(() =>
      loadConfig({ ...prod, PLATFORM_SECRETS_KEY: randomBytes(16).toString('base64') }),
    ).toThrow();
  });

  it('outside production a developer needs no setup: a key is derived and is stable', () => {
    const a = loadConfig({ SESSION_SECRET: SESSION });
    const b = loadConfig({ SESSION_SECRET: SESSION });
    expect(a.platformSecretsKey).toHaveLength(32);
    expect(a.platformSecretsKey?.equals(b.platformSecretsKey!)).toBe(true);
    const other = loadConfig({ SESSION_SECRET: `${SESSION}-other` });
    expect(other.platformSecretsKey?.equals(a.platformSecretsKey!)).toBe(false);
  });

  it('an explicit key beats the derived one outside production too', () => {
    const key = randomBytes(32);
    const c = loadConfig({ SESSION_SECRET: SESSION, PLATFORM_SECRETS_KEY: key.toString('base64') });
    expect(c.platformSecretsKey?.equals(key)).toBe(true);
  });
});
