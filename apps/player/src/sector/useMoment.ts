import { useEffect, useState } from 'react';

const TICK_MS = 10_000;

/** The corrected clock of a sector board, in ms: it ticks every 10 s, so "now" moves without a state refresh. */
export function useMoment(now: () => Date): number {
  const [ms, setMs] = useState(() => now().getTime());
  useEffect(() => {
    // The boards work in whole minutes: the state changes (and the board redraws) only when the minute does.
    const tick = () => {
      const n = now().getTime();
      setMs((prev) => (Math.floor(prev / 60_000) === Math.floor(n / 60_000) ? prev : n));
    };
    tick();
    const id = setInterval(tick, TICK_MS);
    return () => clearInterval(id);
  }, [now]);
  return ms;
}
