import { describe, expect, it } from 'vitest';
import { cabinetLoginUrl } from './cabinet-address.js';

describe('cabinetLoginUrl', () => {
  it('uses the configured base path, default /organization', () => {
    expect(cabinetLoginUrl('https://display.itbells.app', undefined)).toBe(
      'https://display.itbells.app/organization/login',
    );
    expect(cabinetLoginUrl('https://display.itbells.app', '/cabinet')).toBe(
      'https://display.itbells.app/cabinet/login',
    );
  });
  it('normalizes slashes and never returns the superadmin path for an empty value', () => {
    expect(cabinetLoginUrl('https://x.test', 'org/')).toBe('https://x.test/org/login');
    expect(cabinetLoginUrl('https://x.test', '')).toBe('https://x.test/organization/login');
    expect(cabinetLoginUrl('https://x.test', '/')).toBe('https://x.test/organization/login');
  });
});
