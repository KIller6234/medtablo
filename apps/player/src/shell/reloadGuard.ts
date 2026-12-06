const KEY = 'medtablo.reloads';
/** At most this many automatic reloads inside the window; then the page only retries slowly. */
export const RELOAD_MAX = 3;
export const RELOAD_WINDOW_MS = 10 * 60_000;

type Store = Pick<Storage, 'getItem' | 'setItem'>;

/**
 * Reload-loop guard (task 8.3): the reload times live in sessionStorage, so they survive the
 * reload itself. If the count cannot be written, a reload is refused (no counting = a possible loop).
 */
export function createReloadGuard(store: Store, now: () => number) {
  const read = (): number[] => {
    try {
      const v: unknown = JSON.parse(store.getItem(KEY) ?? '[]');
      const t = now();
      return Array.isArray(v)
        ? v.filter((n): n is number => typeof n === 'number' && n <= t && t - n < RELOAD_WINDOW_MS)
        : [];
    } catch {
      return [];
    }
  };
  return {
    count: () => read().length,
    /** True = a reload is allowed now (and is recorded). */
    take(): boolean {
      const list = read();
      if (list.length >= RELOAD_MAX) return false;
      try {
        store.setItem(KEY, JSON.stringify([...list, now()]));
        return true;
      } catch {
        return false;
      }
    },
  };
}

export type ReloadGuard = ReturnType<typeof createReloadGuard>;

/** sessionStorage can throw (blocked storage): then every `take()` says no. */
export function browserGuard(): ReloadGuard {
  const none: Store = {
    getItem: () => null,
    setItem: () => {
      throw new Error('no storage');
    },
  };
  let store = none;
  try {
    store = sessionStorage;
  } catch {
    /* keep `none` */
  }
  return createReloadGuard(store, Date.now);
}

/** One guard per page: every reload path (error boundary, watchdog) counts in the same list. */
export const pageGuard: ReloadGuard = browserGuard();
