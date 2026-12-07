import type { ReloadGuard } from './reloadGuard.js';

/** Waits before the 1st, 2nd, 3rd+ reload in the window (a broken build does not hammer the server). */
const BACKOFF_MS = [3_000, 10_000, 30_000];
/** Past the reload limit the page still retries, slowly. */
export const SLOW_RETRY_MS = 5 * 60_000;

/** Reload after a backoff; over the limit, retry every 5 minutes. Returns a cancel function. */
export function scheduleRecovery({ guard, reload }: { guard: ReloadGuard; reload: () => void }) {
  let timer = setTimeout(
    () => {
      if (guard.take()) return reload();
      timer = setTimeout(reload, SLOW_RETRY_MS);
    },
    BACKOFF_MS[Math.min(guard.count(), BACKOFF_MS.length - 1)],
  );
  return () => clearTimeout(timer);
}
