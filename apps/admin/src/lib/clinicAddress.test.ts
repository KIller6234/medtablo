import { describe, expect, it } from 'vitest';
import { clinicFromPath, isImpersonatePath, isInvitePath, isResetPath } from './clinicAddress.js';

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

  it('does not take the ticket page for a clinic', () => {
    expect(clinicFromPath('/admin/impersonate', '/admin/')).toBeNull();
    expect(clinicFromPath('/impersonate', '/')).toBeNull();
    expect(isImpersonatePath('/admin/impersonate', '/admin/')).toBe(true);
    expect(isImpersonatePath('/admin/impersonate/', '/admin/')).toBe(true);
    expect(isImpersonatePath('/admin/impersonated', '/admin/')).toBe(false);
    expect(isImpersonatePath('/admin/', '/admin/')).toBe(false);
  });
});

describe('the pages of mailed links', () => {
  it('are not clinics and are recognised under both bases', () => {
    for (const [path, base] of [
      ['/admin/invite', '/admin/'],
      ['/invite', '/'],
    ] as const) {
      expect(clinicFromPath(path, base)).toBeNull();
    }
    expect(clinicFromPath('/admin/reset-password', '/admin/')).toBeNull();
    expect(isInvitePath('/admin/invite', '/admin/')).toBe(true);
    expect(isInvitePath('/admin/invite/', '/admin/')).toBe(true);
    expect(isInvitePath('/admin/invited', '/admin/')).toBe(false);
    expect(isInvitePath('/admin/reset-password', '/admin/')).toBe(false);
    expect(isResetPath('/admin/reset-password', '/admin/')).toBe(true);
    expect(isResetPath('/admin/reset-password-x', '/admin/')).toBe(false);
    expect(isResetPath('/admin/', '/admin/')).toBe(false);
  });
});
