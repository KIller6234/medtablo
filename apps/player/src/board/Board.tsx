import type { PlayerState } from '@medtablo/shared';
import { memo, useCallback, useRef, type Ref } from 'react';
import { PAGE_SECONDS, ROWS_PER_PAGE } from '../config.js';
import { useI18n } from '../i18n.js';
import { AlertMap } from '../alert/AlertMap.js';
import { Header } from './Header.js';
import { ScheduleTable } from './ScheduleTable.js';
import { pageSlice } from './paginate.js';
import { todayColumn } from './schedule.js';
import { useFitPages } from './useFitPages.js';
import { usePage } from './usePage.js';

/** The hidden copy with every row. Memoized: a page flip changes neither its rows nor `today`, so
 *  React skips reconciling the whole table. */
const MeasureTable = memo(function MeasureTable({
  rows,
  today,
  showFloor,
  measureRef,
}: {
  rows: PlayerState['doctors'];
  today: number | null;
  showFloor: boolean;
  measureRef: Ref<HTMLTableElement>;
}) {
  return <ScheduleTable rows={rows} today={today} showFloor={showFloor} measureRef={measureRef} />;
});

export function Board({ state, now = () => new Date() }: { state: PlayerState; now?: () => Date }) {
  const { t, code } = useI18n();
  const area = useRef<HTMLDivElement>(null);
  const measure = useRef<HTMLTableElement>(null);
  const showFloor = state.floor === null;
  const counts = useFitPages(state.doctors.length, ROWS_PER_PAGE, area, measure, [
    state.doctors,
    showFloor,
    state.look.largeText,
    // Another language = other header texts: measure again before the next paint, not a frame later.
    code,
  ]);
  const pages = Math.max(1, counts.length);
  const page = usePage(PAGE_SECONDS, counts);
  // Missing flag (a state cached by an older build) = shown.
  const sideMap =
    state.alert !== undefined && state.alert.oblast !== null && state.alert.showMap !== false;
  const rows = pageSlice(state.doctors, counts, page);
  const clock = useCallback(now, [now]);
  const today = todayColumn(clock());
  return (
    <div className="board">
      <Header state={state} now={clock} />
      <div className={sideMap ? 'bmid with-side' : 'bmid'}>
        <main className="bbody">
          {state.doctors.length > 0 ? (
            <div className="tarea" ref={area}>
              <ScheduleTable rows={rows} today={today} showFloor={showFloor} />
              {/* Invisible copy with every row: its row heights decide how many rows fit a page.
                Only where there is a real layout engine (no ResizeObserver = tests: fixed rows). */}
              {typeof ResizeObserver !== 'undefined' && (
                <MeasureTable
                  rows={state.doctors}
                  today={today}
                  showFloor={showFloor}
                  measureRef={measure}
                />
              )}
            </div>
          ) : (
            <p className="empty">{t('empty')}</p>
          )}
          <footer className="pager">{t('page', { p: (page % pages) + 1, n: pages })}</footer>
        </main>
        {/* Side column (6.3): only where alerts are configured for a region. Always on for now: the
          switch "show the map" is not in Settings.alerts yet (see docs/ALERTS.md). */}
        {sideMap && state.alert ? (
          <aside className="bside">
            <AlertMap alert={state.alert} />
          </aside>
        ) : null}
      </div>
    </div>
  );
}
