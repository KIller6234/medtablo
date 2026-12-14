/** Default cabinet base path (ADR 0027); the build may override it with `VITE_CABINET_BASE_PATH`. */
export const DEFAULT_CABINET_BASE_PATH = '/organization';

/** The address of the clinic cabinet sign-in page, shown on the pairing screen. Never the superadmin path. */
export function cabinetLoginUrl(origin: string, basePath: string | undefined): string {
  const trimmed = (basePath ?? '').trim().replace(/^\/+|\/+$/g, '');
  const base = trimmed === '' ? DEFAULT_CABINET_BASE_PATH : `/${trimmed}`;
  return `${origin}${base}/login`;
}
