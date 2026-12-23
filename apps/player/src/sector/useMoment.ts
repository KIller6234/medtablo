import { useEffect, useState } from 'react';

const TICK_MS = 10_000;

/** The corrected clock of a sector board, in ms: it ticks every 10 s, so "now" moves without a state refresh. */
export function useMoment(now: () => Date): number {
  const [ms, setMs] = useState(() => now().getTime());
  useEffect(() => {
    const tick = () => setMs(now().getTime());
    tick();
    const id = setInterval(tick, TICK_MS);
    return () => clearInterval(id);
  }, [now]);
  return ms;
}
