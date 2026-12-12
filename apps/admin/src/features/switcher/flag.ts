/**
 * The switcher filters nothing in the cabinet yet (data is not split by branch), so it is hidden in
 * the production build until it does. `VITE_SWITCHER=true|false` forces it; without it the switcher
 * is on in dev (and e2e) and off in a production build.
 */
export function switcherEnabled(): boolean {
  const forced = import.meta.env.VITE_SWITCHER as string | undefined;
  if (forced === 'true') return true;
  if (forced === 'false') return false;
  return import.meta.env.DEV;
}

/** Products that have a cabinet in this app; others are not offered. */
export const CABINET_PRODUCTS: readonly string[] = ['medical'];
