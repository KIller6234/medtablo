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
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { PAGE_SECONDS } from '../config.js';
import { useI18n } from '../i18n.js';
import { SectorPager } from '../sector/Pager.js';
import { SectorFrame } from '../sector/SectorFrame.js';
import { useFitRows } from '../sector/useFitRows.js';
import { useMoment } from '../sector/useMoment.js';
import { teacherField } from './teacherName.js';
import { splitByCorp } from './corpPages.js';
import { columnParts, gridPages, longestWord, maxColumns, type ColumnPart } from './gridPages.js';
import { pageSlice } from '../board/paginate.js';
import { usePage } from '../board/usePage.js';
import { dateText, CLINIC_TZ } from '../board/schedule.js';
import './edu.css';

const GROUP_ROWS = 8;

type Texts = (key: EduBoardKey, n?: number) => string;

function Lesson({ e, big = false }: { e: DayEntry; big?: boolean }) {
  const { field, code } = useI18n();
  const subject = field(e.tr, 'subject', e.subject);
  const teacher = teacherField(code, field, e.tr, e.teacher);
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

/** "08:30–09:15 · ауд. 12": the separator only between parts that are there. */
const meta = (time: string, room: string, tx: Texts) =>
  [time, room ? `${tx('room')} ${room}` : ''].filter(Boolean).join(' · ');

const range = (e: DayEntry, noBell: string) => (e.start && e.end ? `${e.start}–${e.end}` : noBell);
/** "3" for a lesson, "3–4" for a pair of two bells. */
const numberOf = (e: DayEntry) => (e.span > 1 ? `${e.number}–${e.number + e.span - 1}` : e.number);

/** "pair 2–3, " for a screen reader: the visible grid shows the number only as a column head. */
function PairNo({ e, tx }: { e: DayEntry; tx: Texts }) {
  return (
    <span className="sr-only">
      {tx('lesson')} {numberOf(e)},{' '}
    </span>
  );
}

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
          {entry.note ? (
            <p className="edu-note" lang="uk">
              {entry.note}
            </p>
          ) : null}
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

const LIST_ROWS = 8;

function DayItem({
  e,
  live,
  tx,
  forMeasure = false,
}: {
  e: DayEntry;
  live: boolean;
  tx: Texts;
  /** The invisible copy that is measured: the live look (it is wider) but not the live state for a reader. */
  forMeasure?: boolean;
}) {
  return (
    <li
      aria-current={live && !forMeasure ? 'true' : undefined}
      className={[
        'edu-li',
        live ? 'is-now' : '',
        e.status === 'cancelled' ? 'is-cancelled' : '',
        e.status === 'substituted' ? 'is-subst' : '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <span className="edu-no">
        <PairNo e={e} tx={tx} />
        {live ? (
          <>
            <span className="edu-now-badge">
              <span aria-hidden="true">▶ </span>
              {tx('now')}
            </span>
            <span className="edu-no-n" aria-hidden="true">
              {numberOf(e)}
            </span>
          </>
        ) : (
          <span aria-hidden="true">{numberOf(e)}</span>
        )}
      </span>
      <span className="edu-li-time">{range(e, '')}</span>
      <span className="edu-li-main">
        <Lesson e={e} />
      </span>
      {e.room ? <span className="edu-li-room">{e.room}</span> : <span />}
      <Mark e={e} tx={tx} />
    </li>
  );
}

/**
 * The day of a group as pages: a long day with long names does not fit, and what does not fit goes to the next
 * page (turning every few seconds, with "Page 2 of 3"), never silently below the edge.
 */
function DayList({
  entries,
  nowNumber,
  tx,
  pagerSlot,
  seconds,
  maxRows,
  deps,
}: {
  entries: readonly DayEntry[];
  nowNumber: number | null;
  tx: Texts;
  pagerSlot: HTMLElement | null | undefined;
  seconds: number;
  maxRows: number | undefined;
  deps: readonly unknown[];
}) {
  const area = useRef<HTMLDivElement>(null);
  const measure = useRef<HTMLOListElement>(null);
  const counts = useFitRows(
    entries.length,
    maxRows ?? LIST_ROWS,
    area,
    measure,
    '.edu-li',
    deps,
    maxRows,
  );
  const page = usePage(seconds, counts);
  const shown = pageSlice(
    entries.map((e, i) => ({ e, i })),
    counts,
    page,
  );
  const isNow = (e: DayEntry) => e.number === nowNumber && e.status !== 'cancelled';
  return (
    <>
      <div className="sector-area" ref={area}>
        <ol className="edu-list" data-testid="edu-list">
          {shown.map(({ e, i }) => (
            <DayItem key={`${e.number}-${i}`} e={e} live={isNow(e)} tx={tx} />
          ))}
        </ol>
        <ol className="edu-list sector-measure" ref={measure} aria-hidden="true">
          {entries.map((e, i) => (
            <DayItem key={`${e.number}-${i}`} e={e} live={isNow(e)} tx={tx} forMeasure />
          ))}
        </ol>
      </div>
      <SectorPager page={page} pages={counts.length} slot={pagerSlot} />
    </>
  );
}

function GroupView({
  tt,
  groupId,
  ms,
  tx,
  locale,
  pagerSlot,
  seconds,
  maxRows,
  deps,
}: {
  tt: Timetable;
  groupId: string;
  ms: number;
  tx: Texts;
  locale: string;
  pagerSlot: HTMLElement | null | undefined;
  seconds: number;
  maxRows: number | undefined;
  deps: readonly unknown[];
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
              {day.now.next === null ? <p className="edu-status">{tx('noNext')}</p> : null}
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
            pagerSlot={pagerSlot}
            seconds={seconds}
            maxRows={maxRows}
            deps={deps}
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
  const cell = (e: DayEntry | null, empty: string) =>
    e ? (
      <>
        <Lesson e={e} />
        <span className="edu-cell-meta">{meta(e.start ?? '', e.room, tx)}</span>
        <Mark e={e} tx={tx} />
      </>
    ) : (
      <>
        <span className="edu-dash" aria-hidden="true">
          —
        </span>
        <span className="sr-only">{empty}</span>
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
                cell(
                  day.now.current,
                  day.now.state === 'before'
                    ? tx('notStarted')
                    : day.now.state === 'after'
                      ? tx('lessonsOver')
                      : tx('noLessons'),
                )
              )}
            </td>
            <td>{cell(day.now.next, tx('noNext'))}</td>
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
                  <PairNo e={e} tx={tx} />
                  <Lesson e={e} />
                  <span className="edu-cell-meta">{meta(range(e, ''), e.room, tx)}</span>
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
            <span className="sr-only">{tx('lesson')} </span>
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

/** The words of the entries of a grid: what decides how many bell columns a page may hold. */
const MAX_NARROWER = 14;
type FieldFn = Parameters<typeof teacherField>[1];

function wordsOf(grid: DayGrid, code: string, field: FieldFn): string[] {
  return grid.rows.flatMap((r) =>
    r.cells.flatMap((c) =>
      c.entries.flatMap((e) => [
        e.subject,
        field(e.tr, 'subject', e.subject).text,
        teacherField(code, field, e.tr, e.teacher).text,
        e.room,
      ]),
    ),
  );
}

/**
 * The day grid of a university (ADR 0056): a row per group, a column per bell, a cell per pair, the groups
 * under the title of their corpus. A page holds one corpus and its title is in the head of the table. With many
 * bells and long words the columns of a corpus come in parts (the first half of the day, then the second), so
 * a word is not broken into pieces; when even one row is taller than the page the parts get narrower still.
 */
function GridView({
  edu,
  ms,
  tx,
  pagerSlot,
  rows,
  maxRows,
  seconds,
  deps,
  large,
}: AllProps & { large: boolean }) {
  const { code, field } = useI18n();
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
  const [narrower, setNarrower] = useState(0);
  // The parts of the bell columns of every corpus: as many columns as the longest word allows.
  const fits = useMemo(
    () => grids.map((g) => maxColumns(longestWord(wordsOf(g, code, field)), large)),
    [grids, large, code],
  );
  const parts = useMemo<ColumnPart[][]>(
    () =>
      grids.map((g, c) => {
        const first = g.columns[0] ?? 0;
        const cells = g.rows.flatMap((r) =>
          r.cells.map((cell) => ({ index: cell.start - first, span: cell.span })),
        );
        return columnParts(g.columns.length, cells, Math.max(1, (fits[c] ?? 1) - narrower));
      }),
    [grids, fits, narrower],
  );
  const area = useRef<HTMLDivElement>(null);
  const measure = useRef<HTMLTableElement>(null);
  const fitted = useFitRows(total, rows, area, measure, 'tbody tr', deps, maxRows);
  const counts = useMemo(() => splitByCorp(fitted, corpOfGroup), [fitted, corpOfGroup]);
  const pages = useMemo(
    () => gridPages(counts, corpOfGroup, (c) => parts[c]?.length ?? 1),
    [counts, corpOfGroup, parts],
  );
  // The pager turns pages like rows: a page is as long as its rows, so every page is its own stretch of the cycle.
  const page = usePage(
    seconds,
    useMemo(() => pages.map((p) => p.count), [pages]),
  );
  const ids = useMemo(() => Array.from({ length: total }, (_, i) => i), [total]);
  const current = pages[page % Math.max(1, pages.length)];
  const shown = current ? ids.slice(current.from, current.from + current.count) : [];
  // The invisible copy that is measured: every group, in the widest part of its corpus, under the longest corpus title.
  // It depends on the data, not on the clock (no live badge but a reserved one), so it is built when the data change.
  const widest = useMemo(
    () => Math.max(1, ...parts.flatMap((ps) => ps.map((p) => p.to - p.from))),
    [parts],
  );
  const measured = useMemo(() => {
    const longest = corps.reduce((l, c) => (c.name.length > l.length ? c.name : l), '');
    const ttFor = (g: number) => tts[corpOfGroup[g] ?? 0] ?? tts[0]!;
    const order = [...new Set(ids.map((i) => corpOfGroup[i] ?? 0))];
    const slots = Array.from({ length: widest }, (_, i) => i + 1);
    return (
      <>
        <GridHead name={longest} cols={slots} tt={tts[0]!} tx={tx} />
        {order.map((c) => {
          const grid = grids[c] ?? grids[0]!;
          const part = [...(parts[c] ?? [])].sort((x, y) => y.to - y.from - (x.to - x.from))[0];
          return (
            <GridRows
              key={c}
              ids={ids.filter((i) => (corpOfGroup[i] ?? 0) === c)}
              grid={grid}
              columns={part ? grid.columns.slice(part.from, part.to) : []}
              tt={ttFor}
              edu={edu}
              ms={0}
              tx={tx}
              forMeasure
            />
          );
        })}
      </>
    );
  }, [grids, parts, widest, corps, tts, corpOfGroup, ids, edu, tx]);
  // A row taller than the page cannot be paged: the parts get one bell narrower (cells get wider, rows lower)
  // until the tallest row fits, so a row is never cut by the edge. It stops when a step changes nothing (pairs of
  // several bells keep the parts as wide as they are) and at the widest possible page. New data start again.
  const dataKey = `${code}|${large}|${total}|${fits.join(',')}|${grids.map((g) => g.columns.length).join(',')}`;
  const lastKey = useRef(dataKey);
  const lastWidest = useRef(0);
  useLayoutEffect(() => {
    if (lastKey.current !== dataKey) {
      lastKey.current = dataKey;
      lastWidest.current = 0;
      if (narrower > 0) {
        setNarrower(0);
        return;
      }
    }
    const box = area.current;
    const copy = measure.current;
    if (!box || !copy || total === 0 || widest <= 1 || narrower >= MAX_NARROWER) return;
    if (lastWidest.current === widest) return;
    const head = copy.querySelector('thead')?.getBoundingClientRect().height ?? 0;
    const tallest = [...copy.querySelectorAll('tbody tr')].reduce(
      (h, r) => Math.max(h, r.getBoundingClientRect().height),
      0,
    );
    if (tallest > 0 && head + tallest > box.clientHeight) {
      lastWidest.current = widest;
      setNarrower((n) => n + 1);
    }
  }, [dataKey, narrower, widest, total]);
  if (total === 0) return <p className="edu-status">{tx('noGroups')}</p>;
  const first = shown[0] ?? 0;
  const corp = corpOfGroup[first] ?? 0;
  if (holidayOn(ttOf(first), date) && !edu.all) {
    return <HolidayMessage tt={ttOf(first)} date={date} tx={tx} />;
  }
  const grid = grids[corp] ?? grids[0]!;
  const part = parts[corp]?.[current?.part ?? 0];
  const columns = part ? grid.columns.slice(part.from, part.to) : [];
  const empty = grid.columns.length === 0;
  const cls = 'edu-table edu-grid';
  return (
    <>
      <div className="sector-area" ref={area}>
        <table className={cls} data-testid="edu-grid">
          <caption className="sr-only">
            {corps[corp] ? (
              <>
                {tx('corpus')}: <span lang="uk">{corps[corp]!.name}</span>.{' '}
              </>
            ) : null}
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
              <GridHead name={corps[corp]?.name} cols={columns} tt={tts[corp] ?? tts[0]!} tx={tx} />
              <GridRows
                ids={shown}
                grid={grid}
                columns={columns}
                tt={ttOf}
                edu={edu}
                ms={ms}
                tx={tx}
              />
            </>
          )}
        </table>
        <table className={`${cls} sector-measure`} ref={measure} aria-hidden="true">
          {measured}
        </table>
      </div>
      <SectorPager page={page} pages={pages.length} slot={pagerSlot} />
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
        <GroupView
          tt={tt}
          groupId={String(edu.own)}
          ms={ms}
          tx={tx}
          locale={locale}
          pagerSlot={pagerSlot}
          seconds={state.boardView?.pageSeconds ?? PAGE_SECONDS}
          maxRows={state.boardView?.rowsPerPage}
          deps={deps}
        />
      ) : (
        <>
          {edu.cut ? (
            <p className="edu-status edu-cut" role="status">
              {tx('cut')}
            </p>
          ) : null}
          {mode === 'higher' ? (
            <GridView
              large={state.look.largeText}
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
