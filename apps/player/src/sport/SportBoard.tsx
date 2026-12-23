// The board of the product `sport` (ADR 0052): "now in the hall" and "next", the day of a venue or the table of all
// venues. A lazy chunk: nothing here is part of the main bundle of the player. Everything it shows is computed
// from the compact timetable of `state.sport` and the corrected clock, so it needs no network between two
// state refreshes and works from the offline cache.
import {
  ageText,
  kyivMoment,
  minutesOf,
  nextSessionDate,
  playerSportSchema,
  sportDay,
  sportDayEntries,
  sportVenueDays,
  sportText,
  sportTimetableOf,
  type PlayerSport,
  type PlayerState,
  type SportBoardKey,
  type SportEntry,
  type SportTimetable,
} from '@medtablo/shared';
import { useMemo, useRef } from 'react';
import { PAGE_SECONDS } from '../config.js';
import { useI18n } from '../i18n.js';
import { SectorPager } from '../sector/Pager.js';
import { SectorFrame } from '../sector/SectorFrame.js';
import { useFitCount } from '../sector/useFitCount.js';
import { useFitRows } from '../sector/useFitRows.js';
import { useMoment } from '../sector/useMoment.js';
import { pageSlice } from '../board/paginate.js';
import { usePage } from '../board/usePage.js';
import { dateText, CLINIC_TZ } from '../board/schedule.js';
import './sport.css';

const VENUE_ROWS = 6;
/** Rows of the day list of a venue screen before the layout is measured (and without layout, as in tests). */
const LIST_ROWS = 6;
/** A cell of the all-venues table lists at most this many entries, then "ещё N". */
const CELL_MAX = 2;
/** The card "now in the hall" shows this many running sessions, the card "next" this many; the rest is a count. */
const LIVE_MAX = 3;
const NEXT_MAX = 2;

type Texts = (key: SportBoardKey, arg?: number | string) => string;
interface Ctx {
  sp: PlayerSport;
  tx: Texts;
  lang: string;
}

const range = (e: SportEntry) => `${e.start}–${e.end}`;
const isOff = (e: SportEntry) => e.status === 'cancelled' || e.status === 'moved';
const covers = (e: SportEntry, minutes: number) =>
  minutesOf(e.start) <= minutes && minutes < minutesOf(e.end);

function Name({ e, ctx, big = false }: { e: SportEntry; ctx: Ctx; big?: boolean }) {
  const { field } = useI18n();
  const sec = ctx.sp.sections[Number(e.sectionId)];
  if (!sec) return null;
  const name = field(sec.tr, 'name', sec.name);
  const level = field(sec.tr, 'level', sec.l ?? '');
  const age = ageText(ctx.lang, sec.a ?? null, sec.b ?? null);
  const coach = field(e.tr, 'coach', e.coach);
  const meta = [age, level.text].filter(Boolean).join(' · ');
  return (
    <>
      <span className={big ? 'sport-name sport-big' : 'sport-name'} {...name.attrs}>
        {name.text}
      </span>
      {meta ? <span className="sport-meta">{meta}</span> : null}
      {coach.text ? (
        <>
          <span className="sr-only">, </span>
          <span className="sport-coach" {...coach.attrs}>
            {coach.text}
          </span>
        </>
      ) : null}
    </>
  );
}

function venueName(
  ctx: Ctx,
  id: string | null,
  field: ReturnType<typeof useI18n>['field'],
): string {
  const v = id === null ? undefined : ctx.sp.venues[Number(id)];
  return v ? field(v.tr, 'name', v.name).text : '';
}

/** A status is always a word (never colour alone); a move names the other hall. */
function Mark({ e, ctx }: { e: SportEntry; ctx: Ctx }) {
  const { field } = useI18n();
  if (e.status === 'normal') return null;
  const label =
    e.status === 'cancelled'
      ? ctx.tx('cancelled')
      : e.status === 'moved'
        ? `${ctx.tx('moved')} ${ctx.tx('movedTo', venueName(ctx, e.movedTo, field))}`
        : e.movedFrom !== null
          ? `${ctx.tx('changed')}, ${ctx.tx('movedFrom', venueName(ctx, e.movedFrom, field))}`
          : ctx.tx('changed');
  return <span className={`sport-mark sport-mark-${e.status}`}>{label}</span>;
}

/** One running session. Alone it is a big card; several at once are compact so they all fit the card. */
function Running({
  e,
  ctx,
  minutes,
  compact,
}: {
  e: SportEntry;
  ctx: Ctx;
  minutes: number;
  compact: boolean;
}) {
  const left = minutesOf(e.end) - minutes;
  const total = Math.max(1, minutesOf(e.end) - minutesOf(e.start));
  const done = Math.max(
    0,
    Math.min(100, Math.round(((minutes - minutesOf(e.start)) / total) * 100)),
  );
  const { field } = useI18n();
  const note = field(e.tr, 'note', e.note);
  return (
    <li className={compact ? 'sport-run is-compact' : 'sport-run'}>
      <p className="sport-card-line">
        <Name e={e} ctx={ctx} big={!compact} />
      </p>
      <p className="sport-card-meta">
        <span className="sport-time">{range(e)}</span>
        <Mark e={e} ctx={ctx} />
        {compact ? <span className="sport-left">{ctx.tx('minutesLeft', left)}</span> : null}
      </p>
      {note.text ? <p className="sport-note">{note.text}</p> : null}
      {compact ? null : <p className="sport-left">{ctx.tx('minutesLeft', left)}</p>}
      <div className="sport-bar" aria-hidden="true">
        <div className="sport-bar-fill" style={{ width: `${done}%` }} />
      </div>
    </li>
  );
}

function Upcoming({ e, ctx, off = false }: { e: SportEntry; ctx: Ctx; off?: boolean }) {
  return (
    <li className={off ? 'sport-up is-off' : 'sport-up'}>
      <p className="sport-card-line">
        <Name e={e} ctx={ctx} />
      </p>
      <p className="sport-card-meta">
        <span className="sport-time">{range(e)}</span>
        <Mark e={e} ctx={ctx} />
      </p>
    </li>
  );
}

const keyOf = (e: SportEntry) => `${e.sessionId}-${e.venueId}`;
const More = ({ n, ctx }: { n: number; ctx: Ctx }) =>
  n > 0 ? <li className="sport-more">{ctx.tx('more', n)}</li> : null;

function DayItem({ e, live, ctx }: { e: SportEntry; live: boolean; ctx: Ctx }) {
  return (
    <li
      aria-current={live ? 'true' : undefined}
      className={[
        'sport-li',
        live ? 'is-now' : '',
        isOff(e) ? 'is-off' : '',
        e.status === 'changed' ? 'is-changed' : '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <span className="sport-li-time">
        {live ? (
          <span className="sport-now-badge">
            <span aria-hidden="true">▶ </span>
            {ctx.tx('now')}
          </span>
        ) : null}
        {range(e)}
      </span>
      <span className="sport-li-main">
        <Name e={e} ctx={ctx} />
      </span>
      <Mark e={e} ctx={ctx} />
    </li>
  );
}

/** The day of a venue: as many items as the real height holds, the next page after a while. Nothing is cut. */
function DayList({
  entries,
  nowIds,
  ctx,
  pagerSlot,
  seconds,
  maxRows,
  deps,
}: {
  entries: readonly SportEntry[];
  nowIds: ReadonlySet<string>;
  ctx: Ctx;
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
    '.sport-li',
    deps,
    maxRows,
  );
  const page = usePage(seconds, counts);
  const shown = pageSlice(entries, counts, page);
  const item = (e: SportEntry, i: number) => (
    <DayItem
      key={`${keyOf(e)}-${i}`}
      e={e}
      ctx={ctx}
      live={nowIds.has(`${e.sessionId}:${e.venueId}`) && !isOff(e)}
    />
  );
  return (
    <>
      <div className="sector-area" ref={area}>
        <ol className="sport-list" data-testid="sport-list">
          {shown.map(item)}
        </ol>
        <ol className="sport-list sector-measure" ref={measure} aria-hidden="true">
          {entries.map((e, i) => (
            <DayItem key={`${keyOf(e)}-${i}`} e={e} ctx={ctx} live={false} />
          ))}
        </ol>
      </div>
      <SectorPager page={page} pages={counts.length} slot={pagerSlot} />
    </>
  );
}

function Holiday({ tt, date, ctx }: { tt: SportTimetable; date: string; ctx: Ctx }) {
  const { field } = useI18n();
  const h = tt.holidays.find((x) => x.dateFrom <= date && date <= x.dateTo);
  const title = h ? field(h.tr, 'title', h.title) : null;
  return (
    <div className="sport-holiday" role="status" data-testid="sport-holiday">
      <p className="sport-holiday-title" {...(title?.attrs ?? {})}>
        {title?.text}
      </p>
      <p className="sport-holiday-sub">{ctx.tx('holiday')}</p>
    </div>
  );
}

function VenueView({
  tt,
  venue,
  ms,
  ctx,
  locale,
  pagerSlot,
  seconds,
  maxRows,
  deps,
}: {
  tt: SportTimetable;
  venue: string;
  ms: number;
  ctx: Ctx;
  locale: string;
  pagerSlot: HTMLElement | null | undefined;
  seconds: number;
  maxRows: number | undefined;
  deps: readonly unknown[];
}) {
  const day = sportDay(tt, venue, ms);
  const { minutes } = kyivMoment(ms);
  if (day.holiday) return <Holiday tt={tt} date={day.date} ctx={ctx} />;
  const live = day.now.current;
  const off = day.entries.filter((e) => isOff(e) && covers(e, minutes));
  const allOff = day.entries.length > 0 && day.entries.every(isOff);
  // Today's list stays while it holds anything (a cancelled or moved session is news); only a finished or empty day points ahead.
  const over = day.now.state === 'after' || day.entries.length === 0;
  const upcoming = over ? nextSessionDate(tt, venue, day.date) : null;
  const list = upcoming ? sportDayEntries(tt, upcoming, venue) : day.entries;
  const status =
    day.entries.length === 0
      ? ctx.tx('noSessions')
      : allOff
        ? ctx.tx('allCancelled')
        : day.now.state === 'none'
          ? ctx.tx('noSessions')
          : day.now.state === 'after'
            ? ctx.tx('sessionsOver')
            : day.now.state === 'before'
              ? ctx.tx('notStarted')
              : day.now.state === 'break'
                ? ctx.tx('breakNow')
                : null;
  const nowIds = new Set(live.map((e) => `${e.sessionId}:${e.venueId}`));
  // Cards hold as many entries as fit; the rest is a count, never a cut line (the card does not scroll).
  const cards = [...live, ...off];
  const next = day.now.next;
  const nowBox = useRef<HTMLElement>(null);
  const nextBox = useRef<HTMLElement>(null);
  const fitDeps = [...deps, cards.map(keyOf).join(','), next.map(keyOf).join(','), minutes];
  const nowFit = useFitCount(nowBox, cards.length, LIVE_MAX, fitDeps);
  const nextFit = useFitCount(nextBox, next.length, NEXT_MAX, fitDeps);
  const shownNow = cards.slice(0, nowFit.limit);
  const shownNext = next.slice(0, nextFit.limit);
  return (
    <div className="sport-day sport-venue-view" data-testid="sport-venue-view">
      <div className="sport-left-col">
        <section
          ref={nowBox}
          className={
            nowFit.tight ? 'sport-card sport-card-now is-tight' : 'sport-card sport-card-now'
          }
          aria-label={ctx.tx('nowHall')}
          data-testid="sport-now"
        >
          <h2 className="sport-card-title">{ctx.tx('nowHall')}</h2>
          {cards.length > 0 ? (
            <ul className="sport-stack">
              {shownNow.map((e) =>
                nowIds.has(`${e.sessionId}:${e.venueId}`) ? (
                  <Running
                    key={keyOf(e)}
                    e={e}
                    ctx={ctx}
                    minutes={minutes}
                    compact={cards.length > 1}
                  />
                ) : (
                  <Upcoming key={keyOf(e)} e={e} ctx={ctx} off />
                ),
              )}
              <More n={cards.length - shownNow.length} ctx={ctx} />
            </ul>
          ) : null}
          {status ? <p className="sport-status">{status}</p> : null}
          {day.now.state === 'break' && day.now.minutesLeft !== null ? (
            <p className="sport-left">{ctx.tx('startsIn', day.now.minutesLeft)}</p>
          ) : null}
        </section>
        <section
          ref={nextBox}
          className={
            nextFit.tight ? 'sport-card sport-card-next is-tight' : 'sport-card sport-card-next'
          }
          aria-label={ctx.tx('next')}
          data-testid="sport-next"
        >
          <h2 className="sport-card-title">{ctx.tx('next')}</h2>
          {next.length > 0 ? (
            <ul className="sport-stack">
              {shownNext.map((e) => (
                <Upcoming key={keyOf(e)} e={e} ctx={ctx} />
              ))}
              <More n={next.length - shownNext.length} ctx={ctx} />
            </ul>
          ) : (
            <p className="sport-status">{ctx.tx('noNext')}</p>
          )}
        </section>
      </div>
      <div className="sport-right-col">
        <h2 className="sport-list-title">
          {upcoming
            ? `${ctx.tx('tomorrow')}: ${dateText(new Date(`${upcoming}T12:00:00Z`), CLINIC_TZ, locale)}`
            : ctx.tx('today')}
        </h2>
        {list.length > 0 ? (
          <DayList
            entries={list}
            nowIds={upcoming ? new Set() : nowIds}
            ctx={ctx}
            pagerSlot={pagerSlot}
            seconds={seconds}
            maxRows={maxRows}
            deps={deps}
          />
        ) : (
          <p className="sport-status">{ctx.tx('noSessions')}</p>
        )}
      </div>
    </div>
  );
}

function Cell({
  entries,
  ctx,
  empty,
}: {
  entries: readonly SportEntry[];
  ctx: Ctx;
  empty: string;
}) {
  if (entries.length === 0) return <span className="sport-dash">{empty}</span>;
  const shown = entries.length <= CELL_MAX ? entries : entries.slice(0, CELL_MAX - 1);
  return (
    <ul className="sport-cell">
      {shown.map((e) => (
        <li key={keyOf(e)} className={isOff(e) ? 'is-off' : ''}>
          <Name e={e} ctx={ctx} />
          <span className="sport-cell-meta">{range(e)}</span>
          <Mark e={e} ctx={ctx} />
        </li>
      ))}
      <More n={entries.length - shown.length} ctx={ctx} />
    </ul>
  );
}

/** The rows of the all-venues table; the same markup draws the visible page and the invisible measure copy. */
function VenueRows({
  ids,
  sp,
  days,
  minutes,
  ctx,
}: {
  ids: readonly number[];
  sp: PlayerSport;
  days: ReadonlyMap<string, ReturnType<typeof sportDay>>;
  minutes: number;
  ctx: Ctx;
}) {
  const { field } = useI18n();
  return (
    <tbody>
      {ids.map((i) => {
        const v = sp.venues[i]!;
        const day = days.get(String(i))!;
        const name = field(v.tr, 'name', v.name);
        const off = day.entries.filter((e) => isOff(e) && covers(e, minutes));
        const now = day.now.current.length > 0 ? day.now.current : off;
        const allOff = day.entries.length > 0 && day.entries.every(isOff);
        return (
          <tr key={i}>
            <th scope="row" className="sport-venue" {...name.attrs}>
              {name.text}
              {v.cap ? <span className="sport-cell-meta">{ctx.tx('places', v.cap)}</span> : null}
            </th>
            <td>
              <Cell
                entries={now}
                ctx={ctx}
                empty={
                  day.entries.length === 0
                    ? ctx.tx('noSessions')
                    : allOff
                      ? ctx.tx('allCancelled')
                      : ctx.tx('free')
                }
              />
            </td>
            <td>
              <Cell entries={day.now.next} ctx={ctx} empty={ctx.tx('noNext')} />
            </td>
          </tr>
        );
      })}
    </tbody>
  );
}

function AllView({
  sp,
  tt,
  ms,
  ctx,
  pagerSlot,
  rows,
  maxRows,
  seconds,
  deps,
}: {
  sp: PlayerSport;
  tt: SportTimetable;
  ms: number;
  ctx: Ctx;
  pagerSlot: HTMLElement | null | undefined;
  rows: number;
  maxRows: number | undefined;
  seconds: number;
  deps: readonly unknown[];
}) {
  const total = sp.venues.length;
  const area = useRef<HTMLDivElement>(null);
  const measure = useRef<HTMLTableElement>(null);
  const counts = useFitRows(total, rows, area, measure, 'tbody tr', deps, maxRows);
  const page = usePage(seconds, counts);
  const { minutes } = kyivMoment(ms);
  const ids = useMemo(() => Array.from({ length: total }, (_, i) => i), [total]);
  // Only the rows of the visible page are worked out (and the measure copy, with every row, needs the layout only).
  const shownIds = pageSlice(ids, counts, page);
  const { date, holiday, days } = sportVenueDays(tt, ms, ids.map(String));
  if (total === 0) return <p className="sport-status">{ctx.tx('noVenues')}</p>;
  if (holiday) return <Holiday tt={tt} date={date} ctx={ctx} />;
  const head = (
    <thead>
      <tr>
        <th scope="col">{ctx.tx('venue')}</th>
        <th scope="col">{ctx.tx('now')}</th>
        <th scope="col">{ctx.tx('next')}</th>
      </tr>
    </thead>
  );
  return (
    <>
      <div className="sector-area" ref={area}>
        <table className="sport-table" data-testid="sport-all">
          <caption className="sr-only">{ctx.tx('allVenues')}</caption>
          {head}
          <VenueRows ids={shownIds} sp={sp} days={days} minutes={minutes} ctx={ctx} />
        </table>
        <table className="sport-table sector-measure" ref={measure} aria-hidden="true">
          {head}
          <VenueRows ids={ids} sp={sp} days={days} minutes={minutes} ctx={ctx} />
        </table>
      </div>
      <SectorPager page={page} pages={counts.length} slot={pagerSlot} />
    </>
  );
}

export default function SportBoard({
  state,
  now = () => new Date(),
  pagerSlot,
}: {
  state: PlayerState;
  now?: () => Date;
  pagerSlot?: HTMLElement | null;
}) {
  const { code, locale, field } = useI18n();
  // Parsed again only when the block itself is a new object: the session keeps the same one between equal refreshes.
  const parsed = useMemo(() => playerSportSchema.safeParse(state.sport), [state.sport]);
  const sp = parsed.success ? parsed.data : null;
  const tt = useMemo(() => (sp ? sportTimetableOf(sp) : null), [sp]);
  const ms = useMoment(now);
  const tx: Texts = useMemo(() => (key, arg) => sportText(code, key, arg), [code]);
  const clock = useMemo(() => now, [now]);
  const own = sp && sp.own !== null ? sp.venues[sp.own] : undefined;
  const missing = state.sport === undefined || state.sport === null;
  const place = !sp
    ? tx(missing ? 'noAccess' : 'noData')
    : own
      ? field(own.tr, 'name', own.name).text
      : tx('allVenues');
  const ctx: Ctx = {
    sp: sp ?? { own: null, venues: [], sections: [], sessions: [], changes: [], holidays: [] },
    tx,
    lang: code,
  };
  const maxRows = state.boardView?.rowsPerPage;
  const seconds = state.boardView?.pageSeconds ?? PAGE_SECONDS;
  // What changes the room the lists have: the language (other wrapping), the letters, a ticker, the data.
  const deps = [code, state.look.largeText, state.ticker, state.organization.board, state.sport];
  return (
    <SectorFrame
      kind="sport"
      state={state}
      now={clock}
      place={place}
      subtitleFallback={tx('schedule')}
    >
      {!sp || !tt ? (
        <p className="sport-status" role="status">
          {tx(missing ? 'noAccess' : 'noData')}
        </p>
      ) : sp.own !== null ? (
        <VenueView
          tt={tt}
          venue={String(sp.own)}
          ms={ms}
          ctx={ctx}
          locale={locale}
          pagerSlot={pagerSlot}
          seconds={seconds}
          maxRows={maxRows}
          deps={deps}
        />
      ) : (
        <AllView
          sp={sp}
          tt={tt}
          ms={ms}
          ctx={ctx}
          pagerSlot={pagerSlot}
          rows={maxRows ?? VENUE_ROWS}
          maxRows={maxRows}
          seconds={seconds}
          deps={deps}
        />
      )}
    </SectorFrame>
  );
}
