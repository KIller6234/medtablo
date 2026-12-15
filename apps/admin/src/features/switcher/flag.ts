/**
 * The switcher filters floors and doctors by branch (R2.3, ADR 0030). It stays hidden in the
 * production build until the owner has checked it as a whole (it is not switched on for the clinic
 * yet). `VITE_SWITCHER=true|false` forces it; without it the switcher is on in dev (and e2e) and
 * off in a production build.
 */
export function switcherEnabled(): boolean {
  const forced = import.meta.env.VITE_SWITCHER as string | undefined;
  if (forced === 'true') return true;
  if (forced === 'false') return false;
  return import.meta.env.DEV;
}

/** Products that have a cabinet in this app; others are not offered. */
export const CABINET_PRODUCTS: readonly string[] = ['medical'];
