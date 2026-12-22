// Board branding (P2.14, ADR 0045): the pure parts. The background colour or picture and the footer
// text come with the state; nothing here is shown during an alert (the caller only draws a board).
import { FALLBACK_LANG, textOn, type BoardBrandState } from '@medtablo/shared';
import type { CSSProperties } from 'react';

/**
 * CSS variables of a background COLOUR: the stage takes it, and the few texts that lie directly on it
 * (the page counter, "no doctors") turn black or white, whichever reads better (always >= 4.5:1).
 * A picture sets no variable: it is drawn by `BoardBackdrop` under a veil of the theme colour.
 */
export function brandVars(board: BoardBrandState | undefined): CSSProperties | undefined {
  if (!board?.bgColor || board.bgUrl) return undefined;
  const text = textOn(board.bgColor);
  return { '--bg': board.bgColor, '--bg-text': text } as CSSProperties;
}

export interface FooterText {
  text: string;
  /** `lang` only where the text is not in the page language (a Ukrainian fallback in English). */
  attrs: { lang?: string };
}

/** The footer in the language on screen: English where it has been written, Ukrainian otherwise. */
export function footerOf(board: BoardBrandState | undefined, code: string): FooterText | null {
  const f = board?.footer;
  if (!f || !f.uk) return null;
  if (code === 'en' && f.en) return { text: f.en, attrs: {} };
  return { text: f.uk, attrs: code === FALLBACK_LANG ? {} : { lang: FALLBACK_LANG } };
}
