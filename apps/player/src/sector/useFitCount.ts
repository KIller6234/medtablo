import { useLayoutEffect, useRef, useState, type RefObject } from 'react';

/**
 * How many entries of a card fit its box. Starts with `max` (or all of them), and while the box overflows takes
 * one entry away (the rest becomes a "N more" line); with one entry left and still no room the card turns
 * `tight` (smaller type). Measured before paint, so no frame shows a cut card. Without layout (jsdom) nothing
 * overflows and the answer is `min(total, max)`.
 */
export function useFitCount(
  boxRef: RefObject<HTMLElement | null>,
  total: number,
  max: number,
  /** Anything that changes the content or the room: the entries, the language, the letters, the size. */
  deps: readonly unknown[],
): { limit: number; tight: boolean } {
  const start = Math.max(1, Math.min(total, max));
  const [state, setState] = useState({ limit: start, tight: false });
  const key = `${total}|${max}|${deps.map(String).join('|')}`;
  const seen = useRef(key);
  useLayoutEffect(() => {
    if (seen.current !== key) {
      seen.current = key;
      setState({ limit: start, tight: false });
      return;
    }
    const el = boxRef.current;
    if (!el || el.scrollHeight <= el.clientHeight + 1) return;
    if (state.limit > 1) setState({ limit: state.limit - 1, tight: state.tight });
    else if (!state.tight) setState({ limit: 1, tight: true });
  }, [boxRef, key, start, state]);
  return { limit: Math.min(state.limit, start), tight: state.tight };
}
