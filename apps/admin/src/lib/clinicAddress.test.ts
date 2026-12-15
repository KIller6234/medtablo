import { describe, expect, it } from 'vitest';
import {
  clinicFromPath,
  isImpersonatePath,
  isInvitePath,
  isResetPath,
  isVerifyEmailPath,
} from './clinicAddress.js';

const UUID = '3f2b8c1a-9d4e-4f10-8a21-0c9b7e5d6a11';
const B = '/organization/';

describe('clinicFromPath', () => {
  it.each([
    ['/organization/likarnia-3', B, 'likarnia-3'],
    [`/organization/${UUID}`, B, UUID],
    [`/organization/${UUID}/`, B, UUID],
    ['/organization/Likarnia-3', B, 'Likarnia-3'],
    ['/cabinet/likarnia-3', '/cabinet/', 'likarnia-3'],
  ])('%s under %s is %s', (path, base, key) => {
    expect(clinicFromPath(path, base)).toBe(key);
  });

  it.each([
    ['/', B],
    ['/organization', B],
    ['/organization/', B],
    ['/organization/index.html', B],
    ['/organization/a/b', B],
    ['/organization/%2e%2e', B],
    ['/likarnia-3', B],
    ['/admin/likarnia-3', B],
    [`/organization/${'a'.repeat(101)}`, B],
  ])('%s under %s is the general sign-in', (path, base) => {
    expect(clinicFromPath(path, base)).toBeNull();
  });

  it('does not take the general sign-in page for a clinic', () => {
    expect(clinicFromPath('/organization/login', B)).toBeNull();
    expect(clinicFromPath('/organization/login/', B)).toBeNull();
  });

  it('does not take the ticket page for a clinic', () => {
    expect(clinicFromPath('/organization/impersonate', B)).toBeNull();
    expect(isImpersonatePath('/organization/impersonate', B)).toBe(true);
    expect(isImpersonatePath('/organization/impersonate/', B)).toBe(true);
    expect(isImpersonatePath('/organization/impersonated', B)).toBe(false);
    expect(isImpersonatePath('/organization/', B)).toBe(false);
    expect(isImpersonatePath('/admin/impersonate', B)).toBe(false);
  });
});

describe('the pages of mailed links', () => {
  it('are not clinics and are recognised under the base', () => {
    expect(clinicFromPath('/organization/invite', B)).toBeNull();
    expect(clinicFromPath('/organization/reset-password', B)).toBeNull();
    expect(isInvitePath('/organization/invite', B)).toBe(true);
    expect(isInvitePath('/organization/invite/', B)).toBe(true);
    expect(isInvitePath('/organization/invited', B)).toBe(false);
    expect(isInvitePath('/organization/reset-password', B)).toBe(false);
    expect(isResetPath('/organization/reset-password', B)).toBe(true);
    expect(isResetPath('/organization/reset-password-x', B)).toBe(false);
    expect(isResetPath('/organization/', B)).toBe(false);
    expect(isVerifyEmailPath('/organization/verify-email', B)).toBe(true);
    expect(isVerifyEmailPath('/organization/verify-email/', B)).toBe(true);
    expect(isVerifyEmailPath('/organization/verify-emails', B)).toBe(false);
    expect(clinicFromPath('/organization/verify-email', B)).toBeNull();
    expect(isInvitePath('/admin/invite', B)).toBe(false);
  });
});
