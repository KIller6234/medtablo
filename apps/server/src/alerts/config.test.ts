import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config.js';

const prod = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/x',
  SESSION_SECRET: 's'.repeat(40),
  PUBLIC_URL: 'https://board.example.org',
};

describe('alerts configuration', () => {
  it('defaults: no token, the real API base', () => {
    const c = loadConfig({ NODE_ENV: 'test' });
    expect(c.alertsToken).toBeUndefined();
    expect(c.alertsTokenMalformed).toBe(false);
    expect(c.alertsApiBase).toBe('https://api.alerts.in.ua');
  });

  it('reads the token (trimmed) and a base URL override', () => {
    const c = loadConfig({
      NODE_ENV: 'test',
      ALERTS_TOKEN: '  abcdef0123456789  ',
      ALERTS_API_BASE: 'http://127.0.0.1:4010',
    });
    expect(c.alertsToken).toBe('abcdef0123456789');
    expect(c.alertsApiBase).toBe('http://127.0.0.1:4010');
  });

  it('an empty token is "not set"', () => {
    expect(loadConfig({ NODE_ENV: 'test', ALERTS_TOKEN: '' }).alertsToken).toBeUndefined();
    expect(loadConfig({ NODE_ENV: 'test', ALERTS_TOKEN: '   ' }).alertsTokenMalformed).toBe(false);
  });

  it.each([['has space inside'], ['short'], ['line\nbreak0123456789'], ['кирилиця0123456789']])(
    'a malformed token (%j) is ignored, not fatal (the schedule must still run)',
    (ALERTS_TOKEN) => {
      const c = loadConfig({ NODE_ENV: 'test', ALERTS_TOKEN });
      expect(c.alertsToken).toBeUndefined();
      expect(c.alertsTokenMalformed).toBe(true);
    },
  );

  it('the API base must be a bare origin', () => {
    expect(() => loadConfig({ NODE_ENV: 'test', ALERTS_API_BASE: 'http://x/path' })).toThrow(
      /ALERTS_API_BASE/,
    );
    expect(() => loadConfig({ NODE_ENV: 'test', ALERTS_API_BASE: 'ftp://x' })).toThrow(
      /ALERTS_API_BASE/,
    );
  });

  it('production accepts only an https base', () => {
    expect(() => loadConfig({ ...prod, ALERTS_API_BASE: 'http://api.alerts.in.ua' })).toThrow(
      /https/,
    );
    expect(loadConfig({ ...prod, ALERTS_API_BASE: 'https://api.alerts.in.ua' }).alertsApiBase).toBe(
      'https://api.alerts.in.ua',
    );
  });

  it('production sends the token only to api.alerts.in.ua unless the operator opts in', () => {
    expect(() => loadConfig({ ...prod, ALERTS_API_BASE: 'https://evil.example' })).toThrow(
      /api\.alerts\.in\.ua/,
    );
    expect(
      loadConfig({
        ...prod,
        ALERTS_API_BASE: 'https://mirror.example',
        ALERTS_API_BASE_ALLOW_CUSTOM: 'true',
      }).alertsApiBase,
    ).toBe('https://mirror.example');
    expect(() =>
      loadConfig({
        ...prod,
        ALERTS_API_BASE: 'http://mirror.example',
        ALERTS_API_BASE_ALLOW_CUSTOM: 'true',
      }),
    ).toThrow(/https/);
    // dev and test are free (a local fake)
    expect(
      loadConfig({ NODE_ENV: 'test', ALERTS_API_BASE: 'http://127.0.0.1:4010' }).alertsApiBase,
    ).toBe('http://127.0.0.1:4010');
  });

  it('error messages never contain the token', () => {
    const token = 'SECRET-TOKEN-VALUE-0123456789';
    try {
      loadConfig({ ...prod, ALERTS_TOKEN: token, ALERTS_API_BASE: 'http://x' });
    } catch (e) {
      expect(String((e as Error).message)).not.toContain(token);
    }
  });
});
