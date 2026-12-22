import type { PlayerState } from '@medtablo/shared';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type Ref } from 'react';
import { createPortal } from 'react-dom';
import { PAGE_SECONDS, ROWS_PER_PAGE } from '../config.js';
import { useI18n } from '../i18n.js';
import { AlertMap } from '../alert/AlertMap.js';
import { Header } from './Header.js';
import { ScheduleTable } from './ScheduleTable.js';
import { pageSlice } from './paginate.js';
import { todayColumn } from './schedule.js';
import { useFitPages } from './useFitPages.js';
import { usePage } from './usePage.js';
import { EmbedBlock } from './EmbedBlock.js';
import { BoardFooter } from './Brand.js';
import { footerOf } from './brand.js';
import { Ticker, tickerSegments, useTickerActive } from '../ticker/Ticker.js';
import { QueueStrip } from '../queue/QueueStrip.js';
import { queueView, ticketsByDoctor } from '../queue/view.js';
import { callKey, useFreshCalls } from '../queue/useFreshCalls.js';

/** The hidden copy with every row. Memoized: a page flip changes neither its rows nor `today`, so
 *  React skips reconciling the whole table. */
const MeasureTable = memo(function MeasureTable({
  rows,
  today,
  showFloor,
  measureRef,
  tickets,
}: {
  rows: PlayerState['doctors'];
  today: number | null;
  showFloor: boolean;
  measureRef: Ref<HTMLTableElement>;
  tickets: ReadonlyMap<string, string>;
}) {
  return (
    <ScheduleTable
      rows={rows}
      today={today}
      showFloor={showFloor}
      measureRef={measureRef}
      tickets={tickets}
    />
  );
});

/** Today's column in the clinic zone; re-checked every second so midnight moves it without a re-render of anything else. */
function useTodayColumn(clock: () => Date): number | null {
  const [today, setToday] = useState(() => todayColumn(clock()));
  useEffect(() => {
    const check = () => setToday(todayColumn(clock()));
    check();
    const id = setInterval(check, 1000);
    return () => clearInterval(id);
  }, [clock]);
  return today;
}

export function Board({
  state,
  queue,
  now = () => new Date(),
  pagerSlot,
  embedLive = true,
}: {
  state: PlayerState;
  /** Live queue calls (7.2). The caller passes `undefined` for a cached or offline state. */
  queue?: PlayerState['queue'];
  now?: () => Date;
  /** The app's bottom strip: the page counter shares one row with the badge and the buttons. */
  pagerSlot?: HTMLElement | null;
  /** The state is fresh from the network: only then the foreign page of the embed block is loaded (ADR 0029). */
  embedLive?: boolean;
}) {
  const { t, code } = useI18n();
  const area = useRef<HTMLDivElement>(null);
  const measure = useRef<HTMLTableElement>(null);
  const showFloor = state.floor === null;
  // The block with a foreign page (ADR 0029): one per clinic, on every screen, beside or below the schedule.
  const embed = state.embed;
  const view = queueView(queue);
  const { tickets, ticketKey } = useMemo(() => {
    const m = ticketsByDoctor(queue, state.doctors);
    return { tickets: m, ticketKey: [...m].join('|') };
  }, [queue, state.doctors]);
  const fresh = useFreshCalls(queue, view ? view.shown.map(callKey) : []);
  // "Вигляд" (R1.7): rows per page and flip period from the admin; absent = the defaults.
  const rowsPerPage = state.boardView?.rowsPerPage ?? ROWS_PER_PAGE;
  const pageSeconds = state.boardView?.pageSeconds ?? PAGE_SECONDS;
  const counts = useFitPages(
    state.doctors.length,
    rowsPerPage,
    area,
    measure,
    [
      state.doctors,
      showFloor,
      state.look.largeText,
      // Another language = other header texts: measure again before the next paint, not a frame later.
      code,
      // The strip and the badges change the free height / the row heights: measure again.
      view?.shown.length,
      view?.more,
      ticketKey,
      // A block beside or below the schedule changes the room it has.
      embed?.placement,
      embed?.sizePct,
    ],
    state.boardView?.rowsPerPage,
  );
  const pages = Math.max(1, counts.length);
  const page = usePage(pageSeconds, counts);
  // Missing flag (a state cached by an older build) = shown.
  // No side map next to a block on the right: both would squeeze the table, the map matters on the alert screen.
  const sideMap =
    state.alert !== undefined &&
    state.alert.oblast !== null &&
    state.alert.showMap !== false &&
    embed?.placement !== 'right';
  const rows = pageSlice(state.doctors, counts, page);
  const clock = useCallback(now, [now]);
  const today = useTodayColumn(clock);
  const pager = <footer className="pager">{t('page', { p: (page % pages) + 1, n: pages })}</footer>;
  // The moving line (D1) has its own row above the bottom strip, so it never covers the schedule.
  const tickerOn = useTickerActive(state.ticker, clock);
  const ticker =
    tickerOn && state.ticker && tickerSegments(state.ticker, state.langRotation.langs).length > 0
      ? state.ticker
      : null;
  const footerOn = footerOf(state.organization.board, code) !== null;
  return (
    <div
      className={[
        'board',
        ticker ? 'has-ticker' : '',
        footerOn ? 'has-foot' : '',
        embed ? `has-embed has-embed-${embed.placement}` : '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <Header state={state} now={clock} />
      {view && <QueueStrip view={view} fresh={fresh} />}
      <div className={sideMap ? 'bmid with-side' : 'bmid'}>
        <main className="bbody">
          {state.doctors.length > 0 ? (
            <div className="tarea" ref={area}>
              <ScheduleTable rows={rows} today={today} showFloor={showFloor} tickets={tickets} />
              {/* Invisible copy with every row: its row heights decide how many rows fit a page.
                Only where there is a real layout engine (no ResizeObserver = tests: fixed rows). */}
              {typeof ResizeObserver !== 'undefined' && (
                <MeasureTable
                  rows={state.doctors}
                  today={today}
                  showFloor={showFloor}
                  measureRef={measure}
                  tickets={tickets}
                />
              )}
            </div>
          ) : (
            <p className="empty">{t('empty')}</p>
          )}
          {pagerSlot ? createPortal(pager, pagerSlot) : pager}
        </main>
        {embed?.placement === 'right' ? <EmbedBlock embed={embed} live={embedLive} /> : null}
        {/* Side column (6.3): only where alerts are configured for a region. Always on for now: the
          switch "show the map" is not in Settings.alerts yet (see docs/ALERTS.md). */}
        {sideMap && state.alert ? (
          <aside className="bside">
            <AlertMap alert={state.alert} />
          </aside>
        ) : null}
      </div>
      {embed?.placement === 'bottom' ? <EmbedBlock embed={embed} live={embedLive} /> : null}
      {ticker ? <Ticker ticker={ticker} langs={state.langRotation.langs} /> : null}
      <BoardFooter board={state.organization.board} />
    </div>
  );
}
