import { describe, expect, it } from 'vitest';
import { dbPoolMaxFromEnv, loadConfig } from './config.js';

const SESSION = 'session-secret-session-secret-session-123';
const env = (extra: Record<string, string> = {}) => ({ SESSION_SECRET: SESSION, ...extra });

describe('platform support contact (R1.2)', () => {
  it('is optional: nothing set means no contact', () => {
    const c = loadConfig(env());
    expect(c.supportEmail).toBeUndefined();
    expect(c.supportPhone).toBeUndefined();
  });

  it('reads and trims both values', () => {
    const c = loadConfig(
      env({
        PLATFORM_SUPPORT_EMAIL: ' help@example.org ',
        PLATFORM_SUPPORT_PHONE: ' +380 44 123 45 67 ',
      }),
    );
    expect(c.supportEmail).toBe('help@example.org');
    expect(c.supportPhone).toBe('+380 44 123 45 67');
  });

  it('an empty value counts as unset; one of two is fine', () => {
    const c = loadConfig(
      env({ PLATFORM_SUPPORT_EMAIL: '', PLATFORM_SUPPORT_PHONE: '0800 123 456' }),
    );
    expect(c.supportEmail).toBeUndefined();
    expect(c.supportPhone).toBe('0800 123 456');
  });

  it('whitespace only or empty (as in an env file: `PLATFORM_SUPPORT_EMAIL=`) is unset, not an error', () => {
    const c = loadConfig(env({ PLATFORM_SUPPORT_EMAIL: '   ', PLATFORM_SUPPORT_PHONE: '' }));
    expect(c.supportEmail).toBeUndefined();
    expect(c.supportPhone).toBeUndefined();
  });

  it.each(['not-an-email', 'a@b', 'x'.repeat(250) + '@example.org', 'a b@example.org'])(
    'refuses a bad email %s at start',
    (value) => {
      expect(() => loadConfig(env({ PLATFORM_SUPPORT_EMAIL: value }))).toThrow(
        /PLATFORM_SUPPORT_EMAIL/,
      );
    },
  );

  it.each(['call me', '12', '+'.repeat(5), '1'.repeat(40), '<script>'])(
    'refuses a bad phone %s at start',
    (value) => {
      expect(() => loadConfig(env({ PLATFORM_SUPPORT_PHONE: value }))).toThrow(
        /PLATFORM_SUPPORT_PHONE/,
      );
    },
  );

  it('is not marked as a secret: the error never prints the value of other variables', () => {
    expect(() => loadConfig(env({ PLATFORM_SUPPORT_EMAIL: 'bad' }))).toThrow(
      /^((?!session-secret).)*$/s,
    );
  });
});

describe('superadmin session idle timeout (R1.4d, ADR 0038)', () => {
  it('is 45 minutes unless set', () => {
    expect(loadConfig(env()).platformSessionIdleMs).toBe(45 * 60_000);
    expect(loadConfig(env({ PLATFORM_SESSION_IDLE_MIN: '' })).platformSessionIdleMs).toBe(
      45 * 60_000,
    );
  });

  it.each([['30'], ['45'], ['60']])('accepts %s minutes', (v) => {
    expect(loadConfig(env({ PLATFORM_SESSION_IDLE_MIN: v })).platformSessionIdleMs).toBe(
      Number(v) * 60_000,
    );
  });

  it.each([['29'], ['61'], ['0'], ['-5'], ['abc'], ['45.5']])('refuses %s', (v) => {
    expect(() => loadConfig(env({ PLATFORM_SESSION_IDLE_MIN: v }))).toThrow(
      /PLATFORM_SESSION_IDLE_MIN/,
    );
  });
});

describe('database pool size (R1.4d)', () => {
  it('is 10 unless set', () => {
    expect(loadConfig(env()).dbPoolMax).toBe(10);
    expect(dbPoolMaxFromEnv({})).toBe(10);
    expect(dbPoolMaxFromEnv({ DB_POOL_MAX: '' })).toBe(10);
  });

  it.each([['2'], ['10'], ['50']])('accepts %s', (v) => {
    expect(loadConfig(env({ DB_POOL_MAX: v })).dbPoolMax).toBe(Number(v));
    expect(dbPoolMaxFromEnv({ DB_POOL_MAX: v })).toBe(Number(v));
  });

  it.each([['1'], ['51'], ['0'], ['-1'], ['abc'], ['10.5']])('refuses %s', (v) => {
    expect(() => loadConfig(env({ DB_POOL_MAX: v }))).toThrow(/DB_POOL_MAX/);
    expect(() => dbPoolMaxFromEnv({ DB_POOL_MAX: v })).toThrow(/DB_POOL_MAX/);
  });
});
