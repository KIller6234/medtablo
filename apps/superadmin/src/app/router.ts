// Hash routing: `#/<section>[/<sub-route>]`. The sub-route belongs to the section (a client card).
import { useEffect, useSyncExternalStore } from 'react';

const PREFIX = '#/';

const subscribe = (onChange: () => void) => {
  window.addEventListener('hashchange', onChange);
  return () => window.removeEventListener('hashchange', onChange);
};

export const useHash = (): string => useSyncExternalStore(subscribe, () => window.location.hash);

/** The current section; an unknown or forbidden address is rewritten to the first allowed one. */
export function useRoute<Id extends string>(allowed: readonly [Id, ...Id[]]): Id {
  const hash = useHash();
  const raw = hash.startsWith(PREFIX) ? (hash.slice(PREFIX.length).split(/[?/]/)[0] ?? '') : '';
  const current = allowed.find((id) => id === raw) ?? allowed[0];
  useEffect(() => {
    if (raw === current) return;
    // No new history entry, so Back does not bounce.
    window.history.replaceState(window.history.state, '', `${PREFIX}${current}`);
  }, [raw, current]);
  return current;
}
