// СА-12 (ADR 0048): the encryption of the secrets of the platform settings.
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createSecretBox, parseMasterKey } from './secret-box.js';

const key = () => randomBytes(32);

describe('parseMasterKey', () => {
  it('takes base64 of exactly 32 bytes (standard or url alphabet)', () => {
    const raw = key();
    expect(parseMasterKey(raw.toString('base64'))?.equals(raw)).toBe(true);
    expect(parseMasterKey(raw.toString('base64url'))?.equals(raw)).toBe(true);
  });

  it('refuses anything else, without a message that carries the value', () => {
    for (const bad of [
      '',
      'short',
      randomBytes(16).toString('base64'),
      randomBytes(33).toString('base64'),
      `${'A'.repeat(43)}!`,
      '<paste the key here>',
    ]) {
      expect(parseMasterKey(bad), bad).toBeNull();
    }
  });
});

describe('secret box', () => {
  it('round-trips, in any alphabet, and a value is not stored as it is', () => {
    const box = createSecretBox({ current: key() });
    for (const plain of ['abc', 'пароль з пробілами й «лапками»', 'x'.repeat(1024)]) {
      const stored = box.encrypt('mail.password', plain);
      expect(stored).not.toContain(plain);
      expect(stored.startsWith('s1.')).toBe(true);
      expect(box.decrypt('mail.password', stored)).toBe(plain);
    }
  });

  it('uses a new nonce every time', () => {
    const box = createSecretBox({ current: key() });
    expect(box.encrypt('alerts.token', 'same')).not.toBe(box.encrypt('alerts.token', 'same'));
  });

  it('does not open under another key name (the name is the associated data)', () => {
    const box = createSecretBox({ current: key() });
    const stored = box.encrypt('mail.password', 'secret-value');
    expect(box.decrypt('payment.apiKey', stored)).toBeNull();
    expect(box.decrypt('mail.password', stored)).toBe('secret-value');
  });

  it('does not open a damaged value, a cut one, a foreign key or a wrong version', () => {
    const box = createSecretBox({ current: key() });
    const stored = box.encrypt('mail.password', 'secret-value');
    const [v, kid, nonce, data] = stored.split('.') as [string, string, string, string];
    const flipped = `${data.slice(0, -2)}${data.endsWith('AA') ? 'BB' : 'AA'}`;
    for (const bad of [
      [v, kid, nonce, flipped].join('.'),
      [v, kid, nonce, data.slice(0, 10)].join('.'),
      [v, kid, nonce.slice(0, 4), data].join('.'),
      ['s2', kid, nonce, data].join('.'),
      [v, kid, nonce].join('.'),
      `${stored}.extra`,
      '',
      'plain text',
    ]) {
      expect(box.decrypt('mail.password', bad), bad).toBeNull();
    }
    expect(createSecretBox({ current: key() }).decrypt('mail.password', stored)).toBeNull();
  });

  it('knows which key sealed a value and whether it needs a new seal', () => {
    const oldKey = key();
    const newKey = key();
    const old = createSecretBox({ current: oldKey });
    const stored = old.encrypt('alerts.token', 'a-long-enough-token-1');
    const rotated = createSecretBox({ current: newKey, previous: [oldKey] });
    expect(rotated.decrypt('alerts.token', stored)).toBe('a-long-enough-token-1');
    expect(rotated.needsRotation(stored)).toBe(true);
    const fresh = rotated.encrypt('alerts.token', 'a-long-enough-token-1');
    expect(rotated.needsRotation(fresh)).toBe(false);
    expect(old.decrypt('alerts.token', fresh)).toBeNull();
    // Without the old key as "previous" the old value is lost, and it is said so (null).
    expect(createSecretBox({ current: newKey }).decrypt('alerts.token', stored)).toBeNull();
  });

  it('does not put the key or the value in an error or in JSON of the box', () => {
    const raw = key();
    const box = createSecretBox({ current: raw });
    expect(JSON.stringify(box)).not.toContain(raw.toString('base64'));
    expect(String(box)).not.toContain(raw.toString('hex'));
  });

  it('refuses a key that is not 32 bytes', () => {
    expect(() => createSecretBox({ current: randomBytes(16) })).toThrow(/32 bytes/);
  });
});
