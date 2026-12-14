// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isTicketUrl } from '../api/clients.js';
import { cabinetBasePath, cabinetPath } from './cabinet.js';

afterEach(() => vi.unstubAllEnvs());

describe('cabinet base path', () => {
  it('defaults to /organization', () => {
    expect(cabinetBasePath()).toBe('/organization');
    expect(cabinetPath('login')).toBe('/organization/login');
  });

  it.each([
    ['/clinic', '/clinic'],
    ['/clinic/', '/clinic'],
    ['clinic', '/clinic'],
    ['/a/b', '/a/b'],
  ])('VITE_CABINET_BASE_PATH %s is %s', (raw, expected) => {
    vi.stubEnv('VITE_CABINET_BASE_PATH', raw);
    expect(cabinetBasePath()).toBe(expected);
  });

  it.each([
    [''],
    ['/'],
    ['//evil.example'],
    ['/a b'],
    ['/a?x=1'],
    ['/a#x'],
    ['https://x.org/a'],
    ['/\\x'],
  ])('an unusable value %j falls back to the default', (raw) => {
    vi.stubEnv('VITE_CABINET_BASE_PATH', raw);
    expect(cabinetBasePath()).toBe('/organization');
  });

  it('the ticket page follows the variable', () => {
    expect(isTicketUrl('/organization/impersonate#ticket=tk_1')).toBe(true);
    vi.stubEnv('VITE_CABINET_BASE_PATH', '/clinic');
    expect(isTicketUrl('/clinic/impersonate#ticket=tk_1')).toBe(true);
    expect(isTicketUrl('/organization/impersonate#ticket=tk_1')).toBe(false);
  });
});

describe('isTicketUrl', () => {
  const ok = '/organization/impersonate#ticket=tk_1';

  it('accepts the relative ticket page and a same-origin absolute one', () => {
    expect(isTicketUrl(ok)).toBe(true);
    expect(isTicketUrl(`${window.location.origin}${ok}`)).toBe(true);
  });

  it('accepts the origin named by VITE_CABINET_ORIGIN (dev: another port)', () => {
    vi.stubEnv('VITE_CABINET_ORIGIN', 'http://127.0.0.1:5999');
    expect(isTicketUrl(`http://127.0.0.1:5999${ok}`)).toBe(true);
    expect(isTicketUrl(`http://127.0.0.1:5998${ok}`)).toBe(false);
  });

  it.each([
    ['tab inside', '/\t/evil.example/organization/impersonate#ticket=tk_1'],
    ['newline', '/\n/evil.example/organization/impersonate#ticket=tk_1'],
    ['leading control', '\t//evil.example/organization/impersonate#ticket=tk_1'],
    ['NUL', '/organization/impersonate\u0000#ticket=tk_1'],
    ['DEL', '/organization/impersonate#ticket=tk_1\u007f'],
    ['protocol-relative', '//evil.example/organization/impersonate#ticket=tk_1'],
    ['backslash host', '\\\\evil.example\\organization\\impersonate#ticket=tk_1'],
    ['slash backslash', '/\\evil.example/organization/impersonate#ticket=tk_1'],
    ['javascript scheme', 'javascript:alert(1)'],
    ['javascript with path', 'javascript://x/organization/impersonate#ticket=tk_1'],
    ['cyrillic host', 'https://аpp.example.org/organization/impersonate#ticket=tk_1'],
    ['foreign https origin', 'https://app.example.org/organization/impersonate#ticket=tk_1'],
    ['plain http foreign', 'http://app.example.org/organization/impersonate#ticket=tk_1'],
    ['credentials', `${window.location.origin.replace('//', '//u:p@')}${ok}`],
    ['no ticket', '/organization/impersonate'],
    ['query', '/organization/impersonate?a=1#ticket=tk_1'],
    ['other path', '/organization/login#ticket=tk_1'],
    ['empty', ''],
  ])('refuses %s', (_name, value) => {
    expect(isTicketUrl(value)).toBe(false);
  });
});
