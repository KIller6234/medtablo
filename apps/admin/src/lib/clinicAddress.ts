/**
 * The clinic of a branded sign-in page `/admin/<uuid|slug>` (СА-17), or null for the general one.
 * `base` is where the build is served (`ADMIN_BASE`); the dev server serves it at `/`, and there
 * the same `/admin/<key>` address works through the SPA fallback.
 */
export function clinicFromPath(pathname: string, base: string): string | null {
  const prefix = base === '/' ? '/admin/' : base;
  if (!pathname.startsWith(prefix)) return null;
  const key = pathname.slice(prefix.length).replace(/\/$/, '');
  return !PAGE_KEYS.includes(key) && /^[A-Za-z0-9-]{1,100}$/.test(key) ? key : null;
}

/** The page that trades a support ticket for a session; it is not a clinic address. */
export const IMPERSONATE_KEY = 'impersonate';

/** One-time pages that are not clinics: the invitation and the password reset link of a mail. */
export const INVITE_KEY = 'invite';
export const RESET_KEY = 'reset-password';
const PAGE_KEYS: readonly string[] = [IMPERSONATE_KEY, INVITE_KEY, RESET_KEY];

function isPage(pathname: string, base: string, key: string): boolean {
  const prefix = base === '/' ? '/admin/' : base;
  return pathname.startsWith(prefix) && pathname.slice(prefix.length).replace(/\/$/, '') === key;
}

export const isInvitePath = (pathname: string, base: string): boolean =>
  isPage(pathname, base, INVITE_KEY);
export const isResetPath = (pathname: string, base: string): boolean =>
  isPage(pathname, base, RESET_KEY);

export function isImpersonatePath(pathname: string, base: string): boolean {
  const prefix = base === '/' ? '/admin/' : base;
  return (
    pathname.startsWith(prefix) &&
    pathname.slice(prefix.length).replace(/\/$/, '') === IMPERSONATE_KEY
  );
}
