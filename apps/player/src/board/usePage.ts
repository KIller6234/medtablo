import { useEffect, useRef, useState } from 'react';
import { nextPageStart, pageOfRow } from './paginate.js';

/**
 * The page on screen, as an index into `counts`. The position is remembered as the FIRST ROW of
 * the page, not as a page number: when the pages are re-fitted (another language wraps the text
 * differently) the page that holds the same first row is shown, so the reader is not thrown to
 * another part of the list. Turns a page every `seconds`; paused while the tab is hidden.
 *
 * After a re-fit the remembered row may be in the middle of a page (it was a page start under the
 * old split). That is deliberate: the page that contains it is shown, and the next turn goes to
 * the start of the following page, so the cycle stays gap-free.
 */
export function usePage(seconds: number, counts: readonly number[]): number {
  const [row, setRow] = useState(0);
  const latest = useRef(counts);
  latest.current = counts;
  const pages = counts.length;
  useEffect(() => {
    if (pages <= 1) {
      setRow(0);
      return;
    }
    const id = setInterval(() => {
      if (document.visibilityState === 'visible') setRow((r) => nextPageStart(latest.current, r));
    }, seconds * 1000);
    return () => clearInterval(id);
  }, [seconds, pages > 1]);
  return pageOfRow(counts, row);
}
