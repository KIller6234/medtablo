/**
 * The clinic of a branded sign-in page `/admin/<uuid|slug>` (СА-17), or null for the general one.
 * `base` is where the build is served (`ADMIN_BASE`); the dev server serves it at `/`, and there
 * the same `/admin/<key>` address works through the SPA fallback.
 */
export function clinicFromPath(pathname: string, base: string): string | null {
  const prefix = base === '/' ? '/admin/' : base;
  if (!pathname.startsWith(prefix)) return null;
  const key = pathname.slice(prefix.length).replace(/\/$/, '');
  return key !== IMPERSONATE_KEY && /^[A-Za-z0-9-]{1,100}$/.test(key) ? key : null;
}

/** The page that trades a support ticket for a session; it is not a clinic address. */
export const IMPERSONATE_KEY = 'impersonate';

export function isImpersonatePath(pathname: string, base: string): boolean {
  const prefix = base === '/' ? '/admin/' : base;
  return (
    pathname.startsWith(prefix) &&
    pathname.slice(prefix.length).replace(/\/$/, '') === IMPERSONATE_KEY
  );
}
