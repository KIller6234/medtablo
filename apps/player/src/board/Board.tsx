import type { PlayerState } from '@medtablo/shared';
import { useCallback } from 'react';
import { PAGE_SECONDS, ROWS_PER_PAGE } from '../config.js';
import { uk } from '../i18n.js';
import { Header } from './Header.js';
import { ScheduleTable } from './ScheduleTable.js';
import { pageCount, pageRows, todayColumn } from './schedule.js';
import { usePage } from './usePage.js';

export function Board({ state, now = () => new Date() }: { state: PlayerState; now?: () => Date }) {
  const pages = pageCount(state.doctors.length, ROWS_PER_PAGE);
  const page = usePage(PAGE_SECONDS, pages);
  const rows = pageRows(state.doctors, page, ROWS_PER_PAGE);
  const clock = useCallback(now, [now]);
  return (
    <div className="board">
      <Header state={state} now={clock} />
      <main className="bbody">
        {state.doctors.length > 0 ? (
          <ScheduleTable
            rows={rows}
            today={todayColumn(clock())}
            perPage={ROWS_PER_PAGE}
            showFloor={state.floor === null}
          />
        ) : (
          <p className="empty">{uk.empty}</p>
        )}
        <div className="pager">{uk.page((page % pages) + 1, pages)}</div>
      </main>
    </div>
  );
}
