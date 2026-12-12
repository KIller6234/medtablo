import { tickerActive, type PlayerTicker, type TickerSpeed } from '@medtablo/shared';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../i18n.js';

const FALLBACK = 'uk';
/** Scroll speed in container widths per 100 s (1920 px board: about 77, 125 and 192 px/s). */
const SPEED_CQW: Record<TickerSpeed, number> = { slow: 4, normal: 6.5, fast: 10 };
/** Rough width of one character in container-width percent (font 2.6cqw), used until measured. */
const CHAR_CQW = 1.9;
const MIN_SECONDS = 8;

export interface TickerSegment {
  lang: string;
  text: string;
}

/**
 * What runs: the rotation languages in order, a language without its own text uses Ukrainian, a text
 * that was already shown is not repeated. One continuous line, so the language switch of the board
 * never restarts the scroll.
 */
export function tickerSegments(ticker: PlayerTicker, langs: readonly string[]): TickerSegment[] {
  const out: TickerSegment[] = [];
  const seen = new Set<string>();
  for (const lang of langs) {
    const own = ticker.texts[lang]?.trim();
    const text = own || ticker.texts[FALLBACK]?.trim() || '';
    if (text === '' || seen.has(text)) continue;
    seen.add(text);
    out.push({ lang: own ? lang : FALLBACK, text });
  }
  return out;
}

/** How often the period is checked: the line starts and stops within this many seconds of its minute. */
const ACTIVE_CHECK_MS = 5_000;

/**
 * Whether the period of the ticker contains "now" by the board's own clock (device time corrected by
 * the server offset, so a TV with a wrong clock is still right). Judged on the board, not in the
 * state: the line appears and disappears without a new state, and an offline board never shows an
 * expired line.
 */
export function useTickerActive(ticker: PlayerTicker | undefined, clock: () => Date): boolean {
  const [, rerender] = useState(0);
  const active = ticker ? tickerActive(ticker, clock().getTime()) : false;
  const shown = useRef(active);
  useEffect(() => {
    shown.current = active;
  });
  useEffect(() => {
    if (!ticker || (!ticker.from && !ticker.to)) return;
    const id = setInterval(() => {
      if (tickerActive(ticker, clock().getTime()) !== shown.current) rerender((n) => n + 1);
    }, ACTIVE_CHECK_MS);
    return () => clearInterval(id);
  }, [ticker, clock]);
  return active;
}

const seconds = (speed: TickerSpeed, widthCqw: number) =>
  Math.max(MIN_SECONDS, Math.round(((100 + widthCqw) / SPEED_CQW[speed]) * 10) / 10);

/**
 * Moving line at the bottom of the board. Motion is one CSS transform animation on the compositor
 * (no timers, no layout per frame); the duration is computed once per text from the measured width.
 * With `prefers-reduced-motion` CSS hides the run and shows a still line (`.ticker-still`).
 */
export function Ticker({ ticker, langs }: { ticker: PlayerTicker; langs: readonly string[] }) {
  const { code } = useI18n();
  const segs = useMemo(() => tickerSegments(ticker, langs), [ticker, langs]);
  const key = segs.map((s) => `${s.lang}\n${s.text}`).join('\n\n');
  const root = useRef<HTMLDivElement>(null);
  const run = useRef<HTMLSpanElement>(null);
  const estimate = segs.reduce((n, s) => n + s.text.length * CHAR_CQW + 6, 0);
  const [dur, setDur] = useState(seconds(ticker.speed, estimate));
  useLayoutEffect(() => {
    const measure = () => {
      const box = root.current?.clientWidth ?? 0;
      const full = run.current?.scrollWidth ?? 0;
      // Real layout: the run is padded by one board width, so the text is what is left of it.
      if (box > 0 && full > box) setDur(seconds(ticker.speed, ((full - box) / box) * 100));
      else setDur(seconds(ticker.speed, estimate));
    };
    measure();
    // The width changes after the first paint (web font loaded, window or TV resized): measure again.
    let alive = true;
    void document.fonts?.ready.then(() => {
      if (alive) measure();
    });
    const observer =
      typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => measure());
    if (root.current) observer?.observe(root.current);
    return () => {
      alive = false;
      observer?.disconnect();
    };
  }, [key, ticker.speed, estimate]);
  if (segs.length === 0) return null;
  const still = segs.find((s) => s.lang === code) ?? segs[0]!;
  return (
    <div
      ref={root}
      className="ticker"
      role="marquee"
      aria-live="off"
      data-speed={ticker.speed}
      style={{ ['--ticker-dur' as string]: `${dur}s` }}
    >
      <span key={key} className="ticker-run" ref={run}>
        {segs.map((s) => (
          <span key={s.lang + s.text} className="ticker-seg" lang={s.lang} dir="auto">
            {s.text}
          </span>
        ))}
      </span>
      <span className="ticker-still" lang={still.lang} dir="auto">
        {still.text}
      </span>
    </div>
  );
}
