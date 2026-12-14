/** The clinic cabinet's address on this origin (ADR 0027): one place for every link into it. */
const DEFAULT_BASE = '/organization';

/** `VITE_CABINET_BASE_PATH` (set by the deploy from `ADMIN_BASE`), normalised; a bad value is ignored. */
export function cabinetBasePath(): string {
  const raw = import.meta.env.VITE_CABINET_BASE_PATH?.trim();
  if (!raw) return DEFAULT_BASE;
  const path = `/${raw.replace(/^\/+/, '').replace(/\/+$/, '')}`;
  return /^\/[\w.-]+(\/[\w.-]+)*$/.test(path) && !path.includes('..') && !raw.startsWith('//')
    ? path
    : DEFAULT_BASE;
}

export const cabinetPath = (page: string): string => `${cabinetBasePath()}/${page}`;

/** An origin besides this one that the cabinet link may use (dev/e2e only); null when unset or invalid. */
export function extraCabinetOrigin(): string | null {
  const raw = import.meta.env.VITE_CABINET_ORIGIN?.trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.origin === raw.replace(/\/$/, '') ? u.origin : null;
  } catch {
    return null;
  }
}
