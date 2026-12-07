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

/**
 * One window listener for the whole app: a "leave guard" (unsaved edits) can refuse a hash change
 * BEFORE any subscriber sees it, so the screen with the edits is never unmounted. A refused move is
 * undone by traversing history (never `location.replace`, which would overwrite the entry the user
 * came from): every committed entry is stamped with an increasing index in `history.state`, so a
 * back/forward is undone with one step the other way, and a new entry (a link) with `history.back()`.
 */
type Proceed = () => void;
type LeaveGuard = (nextHash: string, proceed: Proceed) => boolean;
const guards = new Set<LeaveGuard>();
const listeners = new Set<() => void>();
let committed = '';
let committedIdx = 0;
let lastIdx = 0;
/** A hash the user agreed to go to: let it through once without asking. */
let bypass: string | null = null;
/** An undo is under way: the next change must land on `committed`; anything else is replaced.
 *  Reset after a second at the latest, so a traversal that never fires cannot swallow a later move. */
let restoring = false;
let restoringTimer: ReturnType<typeof setTimeout> | undefined;
function startRestoring() {
  restoring = true;
  clearTimeout(restoringTimer);
  restoringTimer = setTimeout(() => {
    restoring = false;
  }, 1000);
}

/** Rewrites the current entry's hash without a new history entry and without losing its state. */
function replaceHash(hash: string) {
  window.history.replaceState(window.history.state, '', hash);
  if (listeners.size === 0) return;
  committed = window.location.hash;
  listeners.forEach((l) => l());
}
const KEY = '__medtabloIdx';

function stateIdx(): number | undefined {
  const st: unknown = window.history.state;
  if (st && typeof st === 'object' && KEY in st) {
    const v = (st as Record<string, unknown>)[KEY];
    if (typeof v === 'number') return v;
  }
  return undefined;
}

/** Gives the current history entry an index (kept across reloads by the browser). */
function stamp(): number {
  const known = stateIdx();
  if (known !== undefined) {
    lastIdx = Math.max(lastIdx, known);
    return known;
  }
  const idx = Math.max(Date.now(), lastIdx + 1);
  lastIdx = idx;
  const st: unknown = window.history.state;
  const base = st && typeof st === 'object' ? (st as Record<string, unknown>) : {};
  window.history.replaceState({ ...base, [KEY]: idx }, '');
  return idx;
}

/** `guard(nextHash, proceed)` returns false to block the move; `proceed()` performs it later. */
export function registerLeaveGuard(guard: LeaveGuard): () => void {
  guards.add(guard);
  return () => guards.delete(guard);
}

function onHashChange() {
  const next = window.location.hash;
  if (restoring) {
    restoring = false;
    clearTimeout(restoringTimer);
    // History did not lead back where expected (several entries jumped at once): never loop.
    if (next !== committed) window.history.replaceState(window.history.state, '', committed);
    return;
  }
  if (next === committed) return;
  if (bypass === next) bypass = null;
  else if (committed !== '' && guards.size > 0) {
    const idx = stateIdx();
    // An existing entry with a smaller index = Back; otherwise Forward or a new entry.
    const back = idx !== undefined && idx < committedIdx;
    const proceed = () => {
      bypass = next;
      window.history.go(back ? -1 : 1);
    };
    if ([...guards].some((g) => !g(next, proceed))) {
      startRestoring();
      if (back) window.history.go(1);
      else window.history.back();
      return;
    }
  }
  committed = next;
  committedIdx = stamp();
  listeners.forEach((l) => l());
}

function subscribe(cb: () => void): () => void {
  if (listeners.size === 0) {
    committed = window.location.hash;
    committedIdx = stamp();
    window.addEventListener('hashchange', onHashChange);
  }
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
    if (listeners.size === 0) window.removeEventListener('hashchange', onHashChange);
  };
}

const getHash = () => (listeners.size > 0 ? committed : window.location.hash);

/** Second path segment of `#/languages/de` (the tab's own sub-route), decoded; '' when absent. */
export function subRoute(hash: string): string {
  const rest = hash.startsWith(PREFIX) ? hash.slice(PREFIX.length) : '';
  const part = rest.split(/[?]/)[0]?.split('/')[1] ?? '';
  try {
    return decodeURIComponent(part);
  } catch {
    return '';
  }
}

/** Current hash as the app sees it (follows the guard); for a tab's own sub-route. */
export function useHash(): string {
  return useSyncExternalStore(subscribe, getHash);
}

/** Current tab from `location.hash`; rewrites an unknown/forbidden hash to the first allowed tab. */
export function useRoute(allowed: readonly TabId[]): TabId {
  const hash = useSyncExternalStore(subscribe, getHash);
  const tab = resolveTab(hash, allowed);
  const rawTab = hash.startsWith(PREFIX) ? (hash.slice(PREFIX.length).split(/[?/]/)[0] ?? '') : '';
  const fix = useCallback(() => {
    // A sub-route (`#/languages/de`) is the tab's own business: only the tab id is checked.
    if (rawTab !== tab) replaceHash(`${PREFIX}${tab}`);
  }, [rawTab, tab]);
  useEffect(fix, [fix, hash]);
  return tab;
}
