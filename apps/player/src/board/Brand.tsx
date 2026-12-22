import type { BoardBrandState } from '@medtablo/shared';
import { useEffect, useState, type CSSProperties } from 'react';
import { useI18n } from '../i18n.js';
import { footerOf } from './brand.js';

/**
 * The background picture (P2.14): fetched after the schedule is on screen and drawn only when it has
 * loaded, so a slow or missing picture never delays or breaks the board (the theme background stays).
 * The veil is the theme colour at the strength the clinic chose (never below the AA floor of the
 * server), so the text lying directly on the picture stays readable.
 */
export function BoardBackdrop({ url, dim }: { url: string; dim: number }) {
  const [ready, setReady] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const img = new Image();
    img.onload = () => {
      if (live) setReady(url);
    };
    img.onerror = () => {
      if (live) setReady(null);
    };
    img.src = url;
    return () => {
      live = false;
      img.onload = null;
      img.onerror = null;
    };
  }, [url]);
  if (ready !== url) return null;
  return (
    <div
      className="bgl"
      aria-hidden="true"
      style={{ backgroundImage: `url("${url}")`, '--dim': dim / 100 } as CSSProperties}
    />
  );
}

/** One short plain-text line at the bottom of the board; React escapes the text, nothing here is a link. */
export function BoardFooter({ board }: { board: BoardBrandState | undefined }) {
  const { code } = useI18n();
  const f = footerOf(board, code);
  if (!f) return null;
  return (
    <footer className="bfoot" {...f.attrs}>
      <span className="bfoot-text">{f.text}</span>
    </footer>
  );
}
