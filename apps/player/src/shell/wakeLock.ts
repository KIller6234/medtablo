/**
 * Screen Wake Lock (task 8.3): keeps the screen on where the browser allows it. The browser drops
 * the lock when the tab is hidden, so it is requested again when the page is visible. Denied or
 * unsupported: silently nothing (the board works the same, the TV's own settings decide).
 */
export function keepAwake(
  nav: Pick<Navigator, 'wakeLock'>,
  doc: Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>,
): () => void {
  if (!nav.wakeLock) return () => undefined;
  let held: WakeLockSentinel | null = null;
  let busy = false;
  let stopped = false;
  const acquire = async () => {
    if (stopped || busy || held || doc.visibilityState !== 'visible') return;
    busy = true;
    try {
      const s = await nav.wakeLock.request('screen');
      if (stopped) return void s.release().catch(() => undefined);
      held = s;
      s.addEventListener('release', () => {
        if (held === s) held = null;
        void acquire();
      });
    } catch {
      /* denied (battery saver, policy): no retry loop; the next visibility change tries again */
    } finally {
      busy = false;
    }
  };
  doc.addEventListener('visibilitychange', acquire);
  void acquire();
  return () => {
    stopped = true;
    doc.removeEventListener('visibilitychange', acquire);
    void held?.release().catch(() => undefined);
  };
}
