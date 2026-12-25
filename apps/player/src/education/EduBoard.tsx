// The board of the product `education` (ADR 0051): "now / next" of a group, the day of a group or the
// table of all groups. A lazy chunk: nothing here is part of the main bundle of the player. Everything it
// shows is computed from the compact timetable of `state.edu` and the corrected clock, so it needs no
// network between two state refreshes and works from the offline cache.
import {
  eduText,
  playerEduSchema,
  dayGrid,
  groupDay,
  holidayOn,
  nextLessonDate,
  dayEntries,
  kyivMoment,
  timetableOf,
  type DayEntry,
  type DayGrid,
  type EduBoardKey,
  type PlayerEdu,
  type PlayerState,
  type Timetable,
} from '@medtablo/shared';
import { useMemo, useRef } from 'react';
import { PAGE_SECONDS } from '../config.js';
import { useI18n } from '../i18n.js';
import { SectorPager } from '../sector/Pager.js';
import { SectorFrame } from '../sector/SectorFrame.js';
import { useFitRows } from '../sector/useFitRows.js';
import { useMoment } from '../sector/useMoment.js';
import { splitByCorp } from './corpPages.js';
import { pageSlice } from '../board/paginate.js';
import { usePage } from '../board/usePage.js';
import { dateText, CLINIC_TZ } from '../board/schedule.js';
import './edu.css';

const GROUP_ROWS = 8;

type Texts = (key: EduBoardKey, n?: number) => string;

function Lesson({ e, big = false }: { e: DayEntry; big?: boolean }) {
  const { field } = useI18n();
  const subject = field(e.tr, 'subject', e.subject);
  const teacher = field(e.tr, 'teacher', e.teacher);
  return (
    <>
      <span className={big ? 'edu-subject edu-big' : 'edu-subject'} {...subject.attrs}>
        {subject.text}
      </span>
      {teacher.text ? (
        <>
          <span className="sr-only">, </span>
          <span className="edu-teacher" {...teacher.attrs}>
            {teacher.text}
          </span>
        </>
      ) : null}
    </>
  );
}

const range = (e: DayEntry, noBell: string) => (e.start && e.end ? `${e.start}–${e.end}` : noBell);
/** "3" for a lesson, "3–4" for a pair of two bells. */
const numberOf = (e: DayEntry) => (e.span > 1 ? `${e.number}–${e.number + e.span - 1}` : e.number);

function Mark({ e, tx }: { e: DayEntry; tx: Texts }) {
  if (e.status === 'normal') return null;
  return (
    <span className={`edu-mark edu-mark-${e.status}`}>
      {e.status === 'cancelled' ? tx('cancelled') : tx('substituted')}
    </span>
  );
}

/** The card "Now" / "Next" of one group. */
function Card({
  kind,
  entry,
  tx,
  minutes,
  left,
  children,
}: {
  kind: 'now' | 'next';
  entry: DayEntry | null;
  tx: Texts;
  minutes?: number | null;
  left?: number | null;
  children?: React.ReactNode;
}) {
  const title = tx(kind);
  return (
    <section className={`edu-card edu-card-${kind}`} aria-label={title} data-testid={`edu-${kind}`}>
      <h2 className="edu-card-title">{title}</h2>
      {entry ? (
        <>
          <p className="edu-card-line">
            <Lesson e={entry} big={kind === 'now'} />
          </p>
          <p className="edu-card-meta">
            <span className="edu-time">{range(entry, tx('noBell'))}</span>
            {entry.room ? (
              <span className="edu-room">
                {tx('room')} {entry.room}
              </span>
            ) : null}
            <Mark e={entry} tx={tx} />
          </p>
          {entry.note ? <p className="edu-note">{entry.note}</p> : null}
          {kind === 'now' && left != null && minutes != null && entry.start && entry.end ? (
            <>
              <p className="edu-left">{tx('minutesLeft', left)}</p>
              <div className="edu-bar" aria-hidden="true">
                <div className="edu-bar-fill" style={{ width: `${progress(entry, minutes)}%` }} />
              </div>
            </>
          ) : null}
        </>
      ) : null}
      {children}
    </section>
  );
}

function progress(e: DayEntry, minutes: number): number {
  const [h1, m1] = (e.start ?? '0:0').split(':').map(Number);
  const [h2, m2] = (e.end ?? '0:0').split(':').map(Number);
  const from = (h1 ?? 0) * 60 + (m1 ?? 0);
  const to = (h2 ?? 0) * 60 + (m2 ?? 0);
  if (to <= from) return 0;
  return Math.max(0, Math.min(100, Math.round(((minutes - from) / (to - from)) * 100)));
}

function DayList({
  entries,
  nowNumber,
  tx,
}: {
  entries: readonly DayEntry[];
  nowNumber: number | null;
  tx: Texts;
}) {
  return (
    <ol className="edu-list" data-testid="edu-list">
      {entries.map((e, i) => (
        <li
          key={`${e.number}-${i}`}
          aria-current={e.number === nowNumber && e.status !== 'cancelled' ? 'true' : undefined}
          className={[
            'edu-li',
            e.number === nowNumber && e.status !== 'cancelled' ? 'is-now' : '',
            e.status === 'cancelled' ? 'is-cancelled' : '',
            e.status === 'substituted' ? 'is-subst' : '',
          ]
            .filter(Boolean)
            .join(' ')}
        >
          <span className="edu-no">
            {e.number === nowNumber && e.status !== 'cancelled' ? (
              <span className="edu-now-badge">
                <span aria-hidden="true">▶ </span>
                {tx('now')}
              </span>
            ) : (
              numberOf(e)
            )}
          </span>
          <span className="edu-li-time">{range(e, '')}</span>
          <span className="edu-li-main">
            <Lesson e={e} />
          </span>
          {e.room ? <span className="edu-li-room">{e.room}</span> : <span />}
          <Mark e={e} tx={tx} />
        </li>
      ))}
    </ol>
  );
}

function GroupView({
  tt,
  groupId,
  ms,
  tx,
  locale,
}: {
  tt: Timetable;
  groupId: string;
  ms: number;
  tx: Texts;
  locale: string;
}) {
  const day = groupDay(tt, groupId, ms);
  const moment = kyivMoment(ms);
  if (day.holiday) {
    return <HolidayMessage tt={tt} date={day.date} tx={tx} />;
  }
  // After the last lesson of the day (or on a day without lessons) the list shows the next school day.
  const upcoming =
    day.entries.length === 0 || day.now.state === 'after'
      ? nextLessonDate(tt, groupId, day.date)
      : null;
  const listDate = upcoming ?? day.date;
  const listEntries = upcoming ? dayEntries(tt, groupId, upcoming) : day.entries;
  const noBellsAtAll = day.entries.length > 0 && day.now.state === 'none';
  const status =
    day.entries.length === 0
      ? tx('noLessons')
      : day.now.state === 'after'
        ? tx('lessonsOver')
        : day.now.state === 'before'
          ? tx('notStarted')
          : day.now.state === 'break'
            ? tx('breakNow')
            : null;
  return (
    <div className="edu-day" data-testid="edu-group-view">
      <div className="edu-left-col">
        {noBellsAtAll ? null : (
          <>
            <Card
              kind="now"
              entry={day.now.current}
              tx={tx}
              minutes={moment.minutes}
              left={day.now.state === 'during' ? day.now.minutesLeft : null}
            >
              {status ? <p className="edu-status">{status}</p> : null}
              {day.now.state === 'break' && day.now.minutesLeft != null ? (
                <p className="edu-left">{tx('startsIn', day.now.minutesLeft)}</p>
              ) : null}
            </Card>
            <Card kind="next" entry={day.now.next} tx={tx}>
              {day.now.next === null ? (
                <p className="edu-status">
                  <span aria-hidden="true">—</span>
                  <span className="sr-only">{tx('noNext')}</span>
                </p>
              ) : null}
            </Card>
          </>
        )}
      </div>
      <div className="edu-right-col">
        <h2 className="edu-list-title">
          {upcoming
            ? `${tx('tomorrow')}: ${dateText(new Date(`${listDate}T12:00:00Z`), CLINIC_TZ, locale)}`
            : tx('today')}
        </h2>
        {listEntries.length > 0 ? (
          <DayList
            entries={listEntries}
            nowNumber={upcoming ? null : (day.now.current?.number ?? null)}
            tx={tx}
          />
        ) : (
          <p className="edu-status">{tx('noLessons')}</p>
        )}
      </div>
    </div>
  );
}

function HolidayMessage({ tt, date, tx }: { tt: Timetable; date: string; tx: Texts }) {
  const { field } = useI18n();
  const h = tt.holidays.find((x) => x.dateFrom <= date && date <= x.dateTo);
  const title = h ? field(h.tr, 'title', h.title) : null;
  return (
    <div className="edu-holiday" role="status" data-testid="edu-holiday">
      <p className="edu-holiday-title" {...(title?.attrs ?? {})}>
        {title?.text}
      </p>
      <p className="edu-holiday-sub">{tx('holiday')}</p>
    </div>
  );
}

/** Shared by both all-groups views: the pages, the measured copy and the pager. */
interface AllProps {
  edu: PlayerEdu;
  ms: number;
  tx: Texts;
  pagerSlot: HTMLElement | null | undefined;
  rows: number;
  maxRows: number | undefined;
  seconds: number;
  deps: readonly unknown[];
}

function GroupRows({
  ids,
  edu,
  tt,
  ms,
  tx,
}: {
  ids: readonly number[];
  edu: PlayerEdu;
  tt: Timetable;
  ms: number;
  tx: Texts;
}) {
  const { field } = useI18n();
  const cell = (e: DayEntry | null) =>
    e ? (
      <>
        <Lesson e={e} />
        <span className="edu-cell-meta">
          {e.start ?? ''}
          {e.room ? ` · ${tx('room')} ${e.room}` : ''}
        </span>
        <Mark e={e} tx={tx} />
      </>
    ) : (
      <>
        <span className="edu-dash" aria-hidden="true">
          —
        </span>
        <span className="sr-only">{tx('noNext')}</span>
      </>
    );
  return (
    <tbody>
      {ids.map((i) => {
        const g = edu.groups[i]!;
        const day = groupDay(tt, String(i), ms);
        const name = field(g.tr, 'name', g.name);
        const empty = day.entries.length === 0;
        return (
          <tr key={i}>
            <th scope="row" className="edu-group" {...name.attrs}>
              {name.text}
            </th>
            <td>
              {empty ? (
                <span className="edu-dash">{tx('noLessons')}</span>
              ) : day.now.state === 'break' ? (
                <span className="edu-dash">{tx('breakNow')}</span>
              ) : (
                cell(day.now.current)
              )}
            </td>
            <td>{cell(day.now.next)}</td>
          </tr>
        );
      })}
    </tbody>
  );
}

function AllGroupsView({ edu, ms, tx, pagerSlot, rows, maxRows, seconds, deps }: AllProps) {
  const tt = useMemo(() => timetableOf(edu), [edu]);
  const date = kyivMoment(ms).date;
  const total = edu.groups.length;
  const area = useRef<HTMLDivElement>(null);
  const measure = useRef<HTMLTableElement>(null);
  // Pages come from the real height of the rows (long names wrap), the admin's "rows per page" is the cap.
  const counts = useFitRows(total, rows, area, measure, 'tbody tr', deps, maxRows);
  const page = usePage(seconds, counts);
  const ids = useMemo(() => Array.from({ length: total }, (_, i) => i), [total]);
  // Only the rows of the visible page are worked out (a school of 200 groups shows a handful at a time).
  const shown = pageSlice(ids, counts, page);
  if (total === 0) return <p className="edu-status">{tx('noGroups')}</p>;
  if (holidayOn(tt, date)) return <HolidayMessage tt={tt} date={date} tx={tx} />;
  const head = (
    <thead>
      <tr>
        <th scope="col">{tx('group')}</th>
        <th scope="col">{tx('now')}</th>
        <th scope="col">{tx('next')}</th>
      </tr>
    </thead>
  );
  return (
    <>
      <div className="sector-area" ref={area}>
        <table className="edu-table" data-testid="edu-all">
          <caption className="sr-only">{tx('allGroups')}</caption>
          {head}
          <GroupRows ids={shown} edu={edu} tt={tt} ms={ms} tx={tx} />
        </table>
        <table className="edu-table sector-measure" ref={measure} aria-hidden="true">
          {head}
          <GroupRows ids={ids} edu={edu} tt={tt} ms={ms} tx={tx} />
        </table>
      </div>
      <SectorPager page={page} pages={counts.length} slot={pagerSlot} />
    </>
  );
}

/** One group of the grid: a cell per pair, an empty cell (spoken, not only a dash) per free bell. */
function GridRows({
  ids,
  grid,
  columns,
  tt,
  edu,
  ms,
  tx,
  forMeasure = false,
}: {
  /** The invisible copy that is measured: no live badge, no clock, nothing that changes with the second. */
  forMeasure?: boolean;
  ids: readonly number[];
  grid: DayGrid;
  columns: readonly number[];
  tt: (g: number) => Timetable;
  edu: PlayerEdu;
  ms: number;
  tx: Texts;
}) {
  const { field } = useI18n();
  const byId = new Map(grid.rows.map((r) => [r.groupId, r]));
  return (
    <tbody>
      {ids.map((i) => {
        const g = edu.groups[i]!;
        const name = field(g.tr, 'name', g.name);
        const row = byId.get(String(i));
        const now = forMeasure ? null : groupDay(tt(i), String(i), ms).now;
        const byStart = new Map((row?.cells ?? []).map((c) => [c.start, c]));
        const tds: React.ReactNode[] = [];
        let skip = 0;
        for (let ci = 0; ci < columns.length; ci++) {
          const col = columns[ci]!;
          if (skip > 0) {
            skip--;
            continue;
          }
          const c = byStart.get(col);
          if (!c) {
            // Neighbouring free bells are one cell with one spoken text, not a dash and a sentence for each.
            let run = 1;
            while (ci + run < columns.length && !byStart.has(columns[ci + run]!)) run++;
            ci += run - 1;
            tds.push(
              <td key={col} colSpan={run} className="edu-gcell edu-gempty">
                <span aria-hidden="true">—</span>
                <span className="sr-only">{tx('noLessons')}</span>
              </td>,
            );
            continue;
          }
          skip = c.span - 1;
          const live = now?.state === 'during' && now.current?.number === c.start;
          tds.push(
            <td
              key={col}
              colSpan={c.span}
              className={`edu-gcell${live ? ' is-now' : ''}`}
              aria-current={live ? 'true' : undefined}
            >
              {live || forMeasure ? (
                // The copy that is measured reserves the badge in every cell: any pair may be the live one.
                <span className="edu-now-badge" aria-hidden={forMeasure ? 'true' : undefined}>
                  <span aria-hidden="true">▶ </span>
                  {tx('now')}
                </span>
              ) : null}
              {c.entries.map((e, k) => (
                <div
                  key={k}
                  className={`edu-gentry${e.status === 'cancelled' ? ' is-cancelled' : ''}`}
                >
                  <Lesson e={e} />
                  <span className="edu-cell-meta">
                    {range(e, '')}
                    {e.room ? ` · ${tx('room')} ${e.room}` : ''}
                  </span>
                  <Mark e={e} tx={tx} />
                </div>
              ))}
            </td>,
          );
        }
        return (
          <tr key={i}>
            <th scope="row" className="edu-group" {...name.attrs}>
              {name.text}
            </th>
            {tds}
          </tr>
        );
      })}
    </tbody>
  );
}

/** The head of the grid: the corpus title (when there is one), the group column and a column per bell with its start. */
function GridHead({
  name,
  cols,
  tt,
  tx,
}: {
  name: string | undefined;
  cols: readonly number[];
  tt: Timetable;
  tx: Texts;
}) {
  return (
    <thead>
      {name ? (
        <tr>
          <th scope="colgroup" colSpan={cols.length + 1} className="edu-corp">
            {tx('corpus')}: <span lang="uk">{name}</span>
          </th>
        </tr>
      ) : null}
      <tr>
        <th scope="col">{tx('group')}</th>
        {cols.map((n) => (
          <th scope="col" key={n} className="edu-gcol">
            {n}
            <span className="edu-gcol-time">
              {tt.bells.find((b) => b.number === n)?.startTime ?? ''}
            </span>
          </th>
        ))}
      </tr>
    </thead>
  );
}

/**
 * The day grid of a university (ADR 0056): a row per group, a column per bell, a cell per pair, the groups
 * under the title of their corpus. A page holds one corpus and its title is in the head of the table.
 */
function GridView({ edu, ms, tx, pagerSlot, rows, maxRows, seconds, deps }: AllProps) {
  const date = kyivMoment(ms).date;
  const corps = edu.corps ?? [];
  const total = edu.groups.length;
  const corpOfGroup = useMemo(
    () => edu.groups.map((g) => (edu.all ? Math.min(g.c ?? 0, Math.max(0, corps.length - 1)) : 0)),
    [edu, corps.length],
  );
  // One timetable per corpus (its own bells and holidays) on an all-corpuses board, else the one of the screen.
  const tts = useMemo(
    () =>
      edu.all && corps.length > 0 ? corps.map((_, c) => timetableOf(edu, c)) : [timetableOf(edu)],
    [edu, corps],
  );
  const ttOf = (g: number) => tts[corpOfGroup[g] ?? 0] ?? tts[0]!;
  // The columns of a corpus are the bells anyone of its groups has today, so pages of a corpus do not jump.
  const grids = useMemo(
    () =>
      tts.map((tt, c) => {
        const ids = edu.groups.flatMap((_, i) => ((corpOfGroup[i] ?? 0) === c ? [String(i)] : []));
        return dayGrid(tt, ids, date);
      }),
    [tts, edu, corpOfGroup, date],
  );
  const area = useRef<HTMLDivElement>(null);
  const measure = useRef<HTMLTableElement>(null);
  const fitted = useFitRows(total, rows, area, measure, 'tbody tr', deps, maxRows);
  const counts = useMemo(() => splitByCorp(fitted, corpOfGroup), [fitted, corpOfGroup]);
  const page = usePage(seconds, counts);
  const ids = useMemo(() => Array.from({ length: total }, (_, i) => i), [total]);
  const shown = pageSlice(ids, counts, page);
  // The invisible copy that is measured: every group and every bell of every corpus, under the longest corpus title.
  // It depends on the data, not on the clock (no live badge but a reserved one), so it is built when the data change.
  const measured = useMemo(() => {
    const cols = [...new Set(grids.flatMap((g) => g.columns))].sort((x, y) => x - y);
    const longest = corps.reduce((l, c) => (c.name.length > l.length ? c.name : l), '');
    const ttFor = (g: number) => tts[corpOfGroup[g] ?? 0] ?? tts[0]!;
    const order = [...new Set(ids.map((i) => corpOfGroup[i] ?? 0))];
    return (
      <>
        <GridHead name={longest} cols={cols} tt={tts[0]!} tx={tx} />
        {order.map((c) => (
          <GridRows
            key={c}
            ids={ids.filter((i) => (corpOfGroup[i] ?? 0) === c)}
            grid={grids[c] ?? grids[0]!}
            columns={cols}
            tt={ttFor}
            edu={edu}
            ms={0}
            tx={tx}
            forMeasure
          />
        ))}
      </>
    );
  }, [grids, corps, tts, corpOfGroup, ids, edu, tx]);
  if (total === 0) return <p className="edu-status">{tx('noGroups')}</p>;
  const first = shown[0] ?? 0;
  const corp = corpOfGroup[first] ?? 0;
  if (holidayOn(ttOf(first), date) && !edu.all) {
    return <HolidayMessage tt={ttOf(first)} date={date} tx={tx} />;
  }
  const empty = (grids[corp]?.columns.length ?? 0) === 0;
  return (
    <>
      <div className="sector-area" ref={area}>
        <table className="edu-table edu-grid" data-testid="edu-grid">
          <caption className="sr-only">
            {corps[corp] ? `${tx('corpus')}: ${corps[corp]!.name}. ` : ''}
            {tx('allGroups')}
          </caption>
          {empty ? (
            <tbody>
              <tr>
                <td className="edu-status">{tx('noLessons')}</td>
              </tr>
            </tbody>
          ) : (
            <>
              <GridHead
                name={corps[corp]?.name}
                cols={grids[corp]?.columns ?? []}
                tt={tts[corp] ?? tts[0]!}
                tx={tx}
              />
              <GridRows
                ids={shown}
                grid={grids[corp] ?? grids[0]!}
                columns={grids[corp]?.columns ?? []}
                tt={ttOf}
                edu={edu}
                ms={ms}
                tx={tx}
              />
            </>
          )}
        </table>
        <table className="edu-table edu-grid sector-measure" ref={measure} aria-hidden="true">
          {measured}
        </table>
      </div>
      <SectorPager page={page} pages={counts.length} slot={pagerSlot} />
    </>
  );
}

export default function EduBoard({
  state,
  now = () => new Date(),
  pagerSlot,
}: {
  state: PlayerState;
  now?: () => Date;
  pagerSlot?: HTMLElement | null;
}) {
  const { code, locale, field } = useI18n();
  const parsed = useMemo(() => playerEduSchema.safeParse(state.edu), [state.edu]);
  const edu = parsed.success ? parsed.data : null;
  const tt = useMemo(() => (edu ? timetableOf(edu) : null), [edu]);
  const ms = useMoment(now);
  const mode = edu?.mode === 'higher' ? 'higher' : 'school';
  const tx: Texts = useMemo(() => (key, n) => eduText(code, key, n, mode), [code, mode]);
  const clock = useMemo(() => now, [now]);
  const own = edu && edu.own !== null ? edu.groups[edu.own] : undefined;
  const missing = state.edu === undefined || state.edu === null;
  const place = !edu
    ? tx(missing ? 'noAccess' : 'noData')
    : own
      ? field(own.tr, 'name', own.name).text
      : edu?.all
        ? tx('allCorps')
        : tx('allGroups');
  // What changes the room the tables have: the language (other wrapping), the letters, a ticker, the data.
  const deps = [code, state.look.largeText, state.ticker, state.organization.board, state.edu];
  return (
    <SectorFrame
      kind="edu"
      state={state}
      now={clock}
      place={place}
      subtitleFallback={tx('timetable')}
    >
      {!edu || !tt ? (
        <p className="edu-status" role="status">
          {tx(missing ? 'noAccess' : 'noData')}
        </p>
      ) : edu.own !== null ? (
        <GroupView tt={tt} groupId={String(edu.own)} ms={ms} tx={tx} locale={locale} />
      ) : (
        <>
          {edu.cut ? (
            <p className="edu-status edu-cut" role="status">
              {tx('cut')}
            </p>
          ) : null}
          {mode === 'higher' ? (
            <GridView
              edu={edu}
              ms={ms}
              tx={tx}
              pagerSlot={pagerSlot}
              rows={state.boardView?.rowsPerPage ?? GROUP_ROWS}
              maxRows={state.boardView?.rowsPerPage}
              seconds={state.boardView?.pageSeconds ?? PAGE_SECONDS}
              deps={deps}
            />
          ) : (
            <AllGroupsView
              edu={edu}
              ms={ms}
              tx={tx}
              pagerSlot={pagerSlot}
              rows={state.boardView?.rowsPerPage ?? GROUP_ROWS}
              maxRows={state.boardView?.rowsPerPage}
              seconds={state.boardView?.pageSeconds ?? PAGE_SECONDS}
              deps={deps}
            />
          )}
        </>
      )}
    </SectorFrame>
  );
}
