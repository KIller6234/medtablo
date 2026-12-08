// The filters of a list live in the address (`#/<section>?...`), so Back and reload keep them.
import { useHash } from '../app/router.js';

/** Only the known filters (and the page) reach the server, in one fixed order. */
export function useFilters(keys: readonly string[]) {
  const query = useHash().split('?')[1] ?? '';
  const given = new URLSearchParams(query);
  const params = new URLSearchParams();
  for (const key of [...keys, 'page']) {
    const value = given.get(key);
    if (value) params.set(key, value);
  }
  return { query, params };
}

export function goTo(section: string, params: URLSearchParams): void {
  const text = params.toString();
  window.location.hash = text ? `#/${section}?${text}` : `#/${section}`;
}
