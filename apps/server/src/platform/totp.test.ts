import { describe, expect, it } from 'vitest';
import {
  base32Decode,
  base32Encode,
  generateTotpSecret,
  otpauthUri,
  totpCode,
  totpStep,
  verifyTotp,
} from './totp.js';

// RFC 6238 appendix B, SHA-1 column (8 digits).
const RFC_KEY = Buffer.from('12345678901234567890', 'ascii');
const VECTORS: [number, string][] = [
  [59, '94287082'],
  [1111111109, '07081804'],
  [1111111111, '14050471'],
  [1234567890, '89005924'],
  [2000000000, '69279037'],
  [20000000000, '65353130'],
];

describe('totpCode', () => {
  it.each(VECTORS)('RFC 6238 vector at %i s', (seconds, code) => {
    expect(totpCode(RFC_KEY, totpStep(seconds * 1000), 8)).toBe(code);
  });

  it('gives 6 digits by default, with leading zeros kept', () => {
    expect(totpCode(RFC_KEY, totpStep(1111111109 * 1000))).toBe('081804');
  });
});

describe('base32 (RFC 4648)', () => {
  it.each([
    ['f', 'MY'],
    ['fo', 'MZXQ'],
    ['foo', 'MZXW6'],
    ['foobar', 'MZXW6YTBOI'],
  ])('%s', (plain, encoded) => {
    expect(base32Encode(Buffer.from(plain))).toBe(encoded);
    expect(base32Decode(encoded).toString()).toBe(plain);
  });

  it('refuses characters outside the alphabet', () => {
    expect(() => base32Decode('MY1!')).toThrow();
  });

  it('generates 160-bit secrets that differ', () => {
    const a = generateTotpSecret();
    expect(a).toHaveLength(20);
    expect(a.equals(generateTotpSecret())).toBe(false);
  });
});

describe('verifyTotp', () => {
  const now = 1_800_000_015_000;
  const step = totpStep(now);
  const at = (offset: number) => totpCode(RFC_KEY, step + offset);

  it.each([-1, 0, 1])('accepts the step at offset %i and reports it', (offset) => {
    expect(verifyTotp(RFC_KEY, at(offset), now, 0)).toBe(step + offset);
  });

  it.each([-2, 2])('refuses the step at offset %i', (offset) => {
    expect(verifyTotp(RFC_KEY, at(offset), now, 0)).toBeNull();
  });

  it('refuses a used step and every earlier one', () => {
    expect(verifyTotp(RFC_KEY, at(0), now, step)).toBeNull();
    expect(verifyTotp(RFC_KEY, at(-1), now, step)).toBeNull();
    expect(verifyTotp(RFC_KEY, at(1), now, step)).toBe(step + 1);
  });

  it.each(['', '12345', '1234567', 'abcdef', ' 123456'])('refuses the shape %j', (code) => {
    expect(verifyTotp(RFC_KEY, code, now, 0)).toBeNull();
  });
});

describe('otpauthUri', () => {
  it('names the issuer, the account and the parameters', () => {
    const uri = new URL(otpauthUri('op@example.org', 'MZXW6'));
    expect(uri.protocol).toBe('otpauth:');
    expect(uri.host).toBe('totp');
    expect(decodeURIComponent(uri.pathname)).toBe('/MedTablo Platform:op@example.org');
    expect(Object.fromEntries(uri.searchParams)).toEqual({
      secret: 'MZXW6',
      issuer: 'MedTablo Platform',
      algorithm: 'SHA1',
      digits: '6',
      period: '30',
    });
  });
});
