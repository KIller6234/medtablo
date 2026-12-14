import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config.js';

const KEY = 'platform-key-secret-platform-key-secret-1';
const SESSION = 'session-secret-session-secret-session-123';
const prod = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgresql://x:y@127.0.0.1:1/z',
  SESSION_SECRET: SESSION,
  PUBLIC_URL: 'https://app.example.org',
};

describe('platform configuration (ADR 0017)', () => {
  it('outside production: enabled, dev origins, key falls back to SESSION_SECRET', () => {
    const c = loadConfig({ SESSION_SECRET: SESSION });
    expect(c.platformEnabled).toBe(true);
    expect(c.platformOrigins).toEqual(['http://localhost:5175', 'http://localhost:5275']);
    expect(c.platformKeySecret).toBe(SESSION);
    expect(c.platformKeyIsEphemeral).toBe(false);
  });

  it('an explicit key and origins win', () => {
    const c = loadConfig({
      SESSION_SECRET: SESSION,
      PLATFORM_KEY_SECRET: KEY,
      PLATFORM_ORIGINS: 'https://a.example.org, https://b.example.org',
    });
    expect(c.platformKeySecret).toBe(KEY);
    expect(c.platformOrigins).toEqual(['https://a.example.org', 'https://b.example.org']);
  });

  it('without any secret the key is the ephemeral one and is marked as such', () => {
    expect(loadConfig({}).platformKeyIsEphemeral).toBe(true);
  });

  it.each([
    ['nothing', {}],
    ['only the key', { PLATFORM_KEY_SECRET: KEY }],
    ['only the origins', { PLATFORM_ORIGINS: 'https://s.example.org' }],
  ])('production with %s: the platform is off and the server still configures', (_n, extra) => {
    const c = loadConfig({ ...prod, ...extra });
    expect(c.platformEnabled).toBe(false);
  });

  it('production never falls back to SESSION_SECRET or to the dev origins', () => {
    const c = loadConfig(prod);
    expect(c.platformKeySecret).toBeUndefined();
    expect(c.platformOrigins).toEqual([]);
  });

  it('production with both: enabled', () => {
    const c = loadConfig({
      ...prod,
      PLATFORM_KEY_SECRET: KEY,
      PLATFORM_ORIGINS: 'https://s.example.org',
    });
    expect(c.platformEnabled).toBe(true);
  });

  it('production accepts a platform origin equal to PUBLIC_URL (one origin, ADR 0027)', () => {
    expect(() =>
      loadConfig({
        ...prod,
        PLATFORM_KEY_SECRET: KEY,
        PLATFORM_ORIGINS: 'https://s.example.org,https://app.example.org',
      }),
    ).not.toThrow();
  });

  it('production refuses a platform origin equal to a CORS_ORIGINS entry', () => {
    expect(() =>
      loadConfig({
        ...prod,
        PLATFORM_KEY_SECRET: KEY,
        PLATFORM_ORIGINS: 'https://s.example.org',
        CORS_ORIGINS: 'https://s.example.org',
      }),
    ).toThrow(/PLATFORM_ORIGINS/);
  });

  it('outside production the origins may coincide (one dev host)', () => {
    const origin = 'http://localhost:5175';
    expect(() => loadConfig({ PLATFORM_ORIGINS: origin, CORS_ORIGINS: origin })).not.toThrow();
  });

  it.each([
    ['a short key', { PLATFORM_KEY_SECRET: 'short' }],
    ['a placeholder key', { PLATFORM_KEY_SECRET: '<openssl rand -hex 32, a separate value>' }],
    ['a wildcard origin', { PLATFORM_ORIGINS: '*' }],
    ['an origin with a path', { PLATFORM_ORIGINS: 'https://s.example.org/x' }],
  ])('refuses %s without printing the value', (_n, env) => {
    expect(() => loadConfig(env)).toThrow(/PLATFORM_/);
    expect(() => loadConfig(env)).not.toThrow(/openssl rand/);
  });

  describe('CABINET_ORIGIN (the address of the cabinet for support tickets)', () => {
    it('is unset by default (relative ticket path) and read as a bare origin', () => {
      expect(loadConfig({ SESSION_SECRET: SESSION }).cabinetOrigin).toBeUndefined();
      const c = loadConfig({ SESSION_SECRET: SESSION, CABINET_ORIGIN: 'http://localhost:5173' });
      expect(c.cabinetOrigin).toBe('http://localhost:5173');
    });

    it('production requires https and refuses a path, a wildcard or a host with credentials', () => {
      expect(loadConfig({ ...prod, CABINET_ORIGIN: 'https://app.example.org' }).cabinetOrigin).toBe(
        'https://app.example.org',
      );
      for (const bad of [
        'http://app.example.org',
        'https://app.example.org/admin',
        'https://*.example.org',
        'https://user:pw@app.example.org',
      ]) {
        expect(() => loadConfig({ ...prod, CABINET_ORIGIN: bad }), bad).toThrow(/CABINET_ORIGIN/);
      }
    });
  });
});
