/**
 * Addresses of the cabinet pages (ADR 0027). `base` is where the build is served: `ADMIN_BASE`,
 * `/organization/` by default, in the dev server too (`import.meta.env.BASE_URL`).
 */

/** Pages of the cabinet that are not a clinic: the general sign-in and the mailed one-time links. */
export const LOGIN_KEY = 'login';
export const IMPERSONATE_KEY = 'impersonate';
export const INVITE_KEY = 'invite';
export const RESET_KEY = 'reset-password';
export const VERIFY_EMAIL_KEY = 'verify-email';
const PAGE_KEYS: readonly string[] = [
  LOGIN_KEY,
  IMPERSONATE_KEY,
  INVITE_KEY,
  RESET_KEY,
  VERIFY_EMAIL_KEY,
];

/** The part of the path after `base` without a trailing slash, or null when outside the base. */
function keyOf(pathname: string, base: string): string | null {
  if (!pathname.startsWith(base)) return null;
  return pathname.slice(base.length).replace(/\/$/, '');
}

/** The clinic of a branded sign-in page `<base><uuid|slug>` (СА-17), or null for the general one. */
export function clinicFromPath(pathname: string, base: string): string | null {
  const key = keyOf(pathname, base);
  if (key === null) return null;
  return !PAGE_KEYS.includes(key) && /^[A-Za-z0-9-]{1,100}$/.test(key) ? key : null;
}

const isPage = (pathname: string, base: string, key: string): boolean =>
  keyOf(pathname, base) === key;

export const isInvitePath = (pathname: string, base: string): boolean =>
  isPage(pathname, base, INVITE_KEY);
export const isResetPath = (pathname: string, base: string): boolean =>
  isPage(pathname, base, RESET_KEY);
export const isVerifyEmailPath = (pathname: string, base: string): boolean =>
  isPage(pathname, base, VERIFY_EMAIL_KEY);
export const isImpersonatePath = (pathname: string, base: string): boolean =>
  isPage(pathname, base, IMPERSONATE_KEY);
