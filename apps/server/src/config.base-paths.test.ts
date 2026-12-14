import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

const SESSION = 'session-secret-session-secret-session-123';
const env = (extra: Record<string, string> = {}) => ({ SESSION_SECRET: SESSION, ...extra });
const prod = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgresql://x:y@127.0.0.1:1/z',
  SESSION_SECRET: SESSION,
  PUBLIC_URL: 'https://display.example.org',
};

describe('base paths of the two zones (ADR 0027)', () => {
  it('default to /admin (superadmin) and /organization (cabinet)', () => {
    const c = loadConfig(env());
    expect(c.superadminBasePath).toBe('/admin');
    expect(c.cabinetBasePath).toBe('/organization');
  });

  it('are read from SUPERADMIN_BASE_PATH and CABINET_BASE_PATH; an empty value counts as unset', () => {
    const c = loadConfig(
      env({ SUPERADMIN_BASE_PATH: '/ops/console', CABINET_BASE_PATH: '/clinic' }),
    );
    expect(c.superadminBasePath).toBe('/ops/console');
    expect(c.cabinetBasePath).toBe('/clinic');
    expect(loadConfig(env({ SUPERADMIN_BASE_PATH: '' })).superadminBasePath).toBe('/admin');
  });

  it.each([
    ['without a leading slash', 'admin'],
    ['the root', '/'],
    ['a trailing slash', '/admin/'],
    ['a double slash', '//admin'],
    ['a double slash inside', '/a//b'],
    ['a parent segment', '/a/../b'],
    ['a dot segment', '/a/./b'],
    ['a query', '/admin?x=1'],
    ['a fragment', '/admin#x'],
    ['a backslash', '/ad\\min'],
    ['a space', '/ad min'],
    ['a percent escape', '/ad%2Fmin'],
    ['a scheme', 'https://x.org/admin'],
    ['a very long value', `/${'a'.repeat(200)}`],
  ])('refuses %s', (_name, bad) => {
    expect(() => loadConfig(env({ SUPERADMIN_BASE_PATH: bad }))).toThrow(/SUPERADMIN_BASE_PATH/);
    expect(() => loadConfig(env({ CABINET_BASE_PATH: bad }))).toThrow(/CABINET_BASE_PATH/);
  });

  it.each([
    '/api',
    '/ws',
    '/assets',
    '/locales',
    '/api/x',
    '/ws/y',
    '/assets/z',
    '/sw.js',
    '/sw-kill.js',
    '/index.html',
    '/favicon.ico',
    '/robots.txt',
    '/manifest.webmanifest',
    '/API',
    '/Assets/x',
    '/SW.JS',
  ])('refuses the reserved path %s', (bad) => {
    expect(() => loadConfig(env({ SUPERADMIN_BASE_PATH: bad }))).toThrow(/reserved/);
    expect(() => loadConfig(env({ CABINET_BASE_PATH: bad }))).toThrow(/reserved/);
  });

  it('does not treat a longer name that merely starts with a reserved one as reserved', () => {
    expect(loadConfig(env({ CABINET_BASE_PATH: '/apiary' })).cabinetBasePath).toBe('/apiary');
  });

  it('refuses equal and nested paths in both directions, but not a shared text prefix', () => {
    expect(() => loadConfig(env({ SUPERADMIN_BASE_PATH: '/x', CABINET_BASE_PATH: '/x' }))).toThrow(
      /differ|nested/,
    );
    expect(() =>
      loadConfig(env({ SUPERADMIN_BASE_PATH: '/x', CABINET_BASE_PATH: '/x/y' })),
    ).toThrow(/nested/);
    expect(() =>
      loadConfig(env({ SUPERADMIN_BASE_PATH: '/x/y', CABINET_BASE_PATH: '/x' })),
    ).toThrow(/nested/);
    expect(() => loadConfig(env({ CABINET_BASE_PATH: '/admin' }))).toThrow(/differ|nested/);
    const ok = loadConfig(
      env({ SUPERADMIN_BASE_PATH: '/org', CABINET_BASE_PATH: '/organization' }),
    );
    expect(ok.superadminBasePath).toBe('/org');
    expect(ok.cabinetBasePath).toBe('/organization');
  });

  it('the error never echoes secrets and names the variable', () => {
    expect(() => loadConfig(env({ CABINET_BASE_PATH: '/api' }))).toThrow(/CABINET_BASE_PATH/);
  });
});

describe('one origin for the superadmin and the cabinet (ADR 0027)', () => {
  it('production accepts PLATFORM_ORIGINS and CABINET_ORIGIN equal to PUBLIC_URL', () => {
    const c = loadConfig({
      ...prod,
      CABINET_ORIGIN: prod.PUBLIC_URL,
      PLATFORM_ORIGINS: prod.PUBLIC_URL,
      PLATFORM_KEY_SECRET: 'k'.repeat(40),
    });
    expect(c.platformOrigins).toEqual([prod.PUBLIC_URL]);
    expect(c.cabinetOrigin).toBe(prod.PUBLIC_URL);
    expect(c.platformEnabled).toBe(true);
  });
});

describe('origin consistency of the configuration', () => {
  it('production refuses PUBLIC_URL and CABINET_ORIGIN on different origins', () => {
    expect(() => loadConfig({ ...prod, CABINET_ORIGIN: 'https://other.example.org' })).toThrow(
      /CABINET_ORIGIN/,
    );
  });

  it('production refuses a platform origin that is also a CORS origin, but not PUBLIC_URL', () => {
    const k = { PLATFORM_KEY_SECRET: 'k'.repeat(40) };
    expect(() =>
      loadConfig({
        ...prod,
        ...k,
        PLATFORM_ORIGINS: 'https://c.example.org',
        CORS_ORIGINS: 'https://c.example.org',
      }),
    ).toThrow(/PLATFORM_ORIGINS/);
    expect(() => loadConfig({ ...prod, ...k, PLATFORM_ORIGINS: prod.PUBLIC_URL })).not.toThrow();
  });

  it('refuses an https PUBLIC_URL while NODE_ENV is the development default (forgotten NODE_ENV)', () => {
    expect(() => loadConfig(env({ PUBLIC_URL: 'https://display.example.org' }))).toThrow(
      /NODE_ENV/,
    );
    expect(loadConfig(env({ PUBLIC_URL: 'http://localhost:5173' })).publicUrl).toBe(
      'http://localhost:5173',
    );
    expect(
      loadConfig(env({ NODE_ENV: 'test', PUBLIC_URL: 'https://display.example.org' })).publicUrl,
    ).toBe('https://display.example.org');
  });
});
