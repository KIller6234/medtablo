import { useEffect, useState } from 'react';

/** A page counter that grows every `seconds`; `pageRows` wraps it around. Paused when hidden. */
export function usePage(seconds: number, pages: number): number {
  const [page, setPage] = useState(0);
  useEffect(() => {
    if (pages <= 1) {
      setPage(0);
      return;
    }
    const id = setInterval(() => {
      if (document.visibilityState === 'visible') setPage((p) => p + 1);
    }, seconds * 1000);
    return () => clearInterval(id);
  }, [seconds, pages]);
  return page;
}
