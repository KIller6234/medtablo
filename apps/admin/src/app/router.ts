import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { TAB_IDS, type TabId } from './tabs.js';

const PREFIX = '#/';

/** Pure: hash -> tab id; unknown or forbidden hash gives the first allowed tab. */
export function resolveTab(hash: string, allowed: readonly TabId[]): TabId {
  const raw = hash.startsWith(PREFIX) ? hash.slice(PREFIX.length) : '';
  const id = raw.split(/[?/]/)[0] ?? '';
  const found = allowed.find((a) => a === id && TAB_IDS.includes(a));
  const first = allowed[0];
  if (found) return found;
  if (!first) throw new Error('No allowed tabs');
  return first;
}

export function navigate(tab: TabId): void {
  window.location.hash = `${PREFIX}${tab}`;
}

function subscribe(cb: () => void): () => void {
  window.addEventListener('hashchange', cb);
  return () => window.removeEventListener('hashchange', cb);
}

const getHash = () => window.location.hash;

/** Current tab from `location.hash`; rewrites an unknown/forbidden hash to the first allowed tab. */
export function useRoute(allowed: readonly TabId[]): TabId {
  const hash = useSyncExternalStore(subscribe, getHash);
  const tab = resolveTab(hash, allowed);
  const target = `${PREFIX}${tab}`;
  const fix = useCallback(() => {
    if (window.location.hash !== target) window.location.replace(target);
  }, [target]);
  useEffect(fix, [fix, hash]);
  return tab;
}
