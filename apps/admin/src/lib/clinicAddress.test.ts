import { describe, expect, it } from 'vitest';
import { clinicFromPath } from './clinicAddress.js';

const UUID = '3f2b8c1a-9d4e-4f10-8a21-0c9b7e5d6a11';

describe('clinicFromPath', () => {
  it.each([
    ['/admin/likarnia-3', '/admin/', 'likarnia-3'],
    [`/admin/${UUID}`, '/admin/', UUID],
    [`/admin/${UUID}/`, '/admin/', UUID],
    ['/admin/Likarnia-3', '/admin/', 'Likarnia-3'],
    // The dev server serves the cabinet at the root.
    ['/admin/likarnia-3', '/', 'likarnia-3'],
    ['/cabinet/likarnia-3', '/cabinet/', 'likarnia-3'],
  ])('%s under %s is %s', (path, base, key) => {
    expect(clinicFromPath(path, base)).toBe(key);
  });

  it.each([
    ['/', '/'],
    ['/admin', '/'],
    ['/admin/', '/admin/'],
    ['/admin/index.html', '/admin/'],
    ['/admin/a/b', '/admin/'],
    ['/admin/%2e%2e', '/admin/'],
    ['/likarnia-3', '/'],
    [`/admin/${'a'.repeat(101)}`, '/admin/'],
  ])('%s under %s is the general sign-in', (path, base) => {
    expect(clinicFromPath(path, base)).toBeNull();
  });
});
