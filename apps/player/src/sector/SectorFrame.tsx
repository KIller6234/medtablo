// The frame every sector board shares (education, sport; later culture and transport): the header with the
// place, the body, the ticker and the footer of the organization, and the language of the texts.
import type { PlayerState } from '@medtablo/shared';
import { useMemo, type ReactNode } from 'react';
import { BoardFooter } from '../board/Brand.js';
import { footerOf } from '../board/brand.js';
import { Header } from '../board/Header.js';
import { useI18n } from '../i18n.js';
import { Ticker, tickerSegments, useTickerActive } from '../ticker/Ticker.js';
import './sector.css';

export function SectorFrame({
  kind,
  state,
  now,
  place,
  subtitleFallback,
  children,
}: {
  /** The class of the board (`edu`, `sport`): the rules of its own stylesheet hang on it. */
  kind: string;
  state: PlayerState;
  now: () => Date;
  place: string;
  subtitleFallback: string;
  children: ReactNode;
}) {
  const { code } = useI18n();
  const clock = useMemo(() => now, [now]);
  const tickerOn = useTickerActive(state.ticker, clock);
  const ticker =
    tickerOn && state.ticker && tickerSegments(state.ticker, state.langRotation.langs).length > 0
      ? state.ticker
      : null;
  const footerOn = footerOf(state.organization.board, code) !== null;
  const textLang = code === 'en' ? 'en' : 'uk';
  return (
    <div
      className={['board', kind, ticker ? 'has-ticker' : '', footerOn ? 'has-foot' : '']
        .filter(Boolean)
        .join(' ')}
      lang={code === textLang ? undefined : textLang}
    >
      <Header state={state} now={clock} place={place} subtitleFallback={subtitleFallback} />
      <div className="bmid">
        <main className={`bbody ${kind}-body`}>{children}</main>
      </div>
      {ticker ? <Ticker ticker={ticker} langs={state.langRotation.langs} /> : null}
      <BoardFooter board={state.organization.board} />
    </div>
  );
}
