// The board of the product `culture` (ADR 0053): "now in the halls", "next today" and the poster of the next days.
// A lazy chunk: nothing here is part of the main bundle of the player. Everything it shows is computed from the
// compact poster of `state.culture` and the corrected clock, so it needs no network between two state
// refreshes and works from the offline cache.
import {
  cultureBoardDay,
  cultureText,
  cultureTimetableOf,
  isOffShow,
  kyivMoment,
  minutesOf,
  playerCultureSchema,
  type CultureBoardKey,
  type CultureEntry,
  type PlayerCulture,
  type PlayerState,
  type PosterRow,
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
import './culture.css';

/** Rows of the poster before the layout is measured (and without layout, as in tests). */
const LIST_ROWS = 6;
/** The card "now" shows this many running shows, the card "next" this many; the rest is a count. */
const LIVE_MAX = 3;
const NEXT_MAX = 3;

type Texts = (key: CultureBoardKey, arg?: number | string) => string;
interface Ctx {
  cp: PlayerCulture;
  tx: Texts;
  /** An all-halls screen names the hall of every show; a hall screen does not repeat it. */
  showHall: boolean;
}

const range = (e: CultureEntry) => `${e.start}–${e.end}`;
const covers = (e: CultureEntry, minutes: number) =>
  minutesOf(e.start) <= minutes && minutes < minutesOf(e.end);
const keyOf = (e: CultureEntry) => e.showId;

/** The title and the age badge of a show; the kind, the hall, the price and the note are the other lines. */
function Title({ e, ctx, big = false }: { e: CultureEntry; ctx: Ctx; big?: boolean }) {
  const { field } = useI18n();
  const ev = ctx.cp.events[Number(e.eventId)];
  if (!ev) return null;
  const title = field(ev.tr, 'title', ev.t);
  const age = ev.a ?? '';
  return (
    <>
      <span className={big ? 'culture-name culture-big' : 'culture-name'} {...title.attrs}>
        {title.text}
      </span>
      {age ? (
        <span className="culture-age">
          <span className="sr-only">{ctx.tx('ageLimit', age)}</span>
          <span aria-hidden="true">{age}</span>
        </span>
      ) : null}
    </>
  );
}

function Details({ e, ctx }: { e: CultureEntry; ctx: Ctx }) {
  const { field } = useI18n();
  const ev = ctx.cp.events[Number(e.eventId)];
  const kind = ev ? field(ev.tr, 'kind', ev.k ?? '') : null;
  const price = field(e.tr, 'price', e.price);
  const hall = ctx.showHall ? hallName(ctx, e.venueId, field) : '';
  const line = [kind?.text, hall, price.text].filter(Boolean).join(' · ');
  return line ? <span className="culture-meta">{line}</span> : null;
}

function hallName(ctx: Ctx, id: string, field: ReturnType<typeof useI18n>['field']): string {
  const v = ctx.cp.venues[Number(id)];
  return v ? field(v.tr, 'name', v.name).text : '';
}

/** A state is always a word (never colour alone). */
function Mark({ e, ctx }: { e: CultureEntry; ctx: Ctx }) {
  const label =
    e.status === 'cancelled'
      ? ctx.tx('cancelled')
      : e.status === 'moved'
        ? ctx.tx('moved')
        : e.status === 'sold_out'
          ? ctx.tx('soldOut')
          : e.status === 'free_entry'
            ? ctx.tx('freeEntry')
            : '';
  return label ? <span className={`culture-mark culture-mark-${e.status}`}>{label}</span> : null;
}

function Note({ e }: { e: CultureEntry }) {
  const { field } = useI18n();
  const note = field(e.tr, 'note', e.note);
  return note.text ? (
    <p className="culture-note" {...note.attrs}>
      {note.text}
    </p>
  ) : null;
}

/** One running show. Alone it is a big card; several at once are compact so they all fit the card. */
function Running({
  e,
  ctx,
  minutes,
  compact,
}: {
  e: CultureEntry;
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
  return (
    <li className={compact ? 'culture-run is-compact' : 'culture-run'}>
      <p className="culture-card-line">
        <Title e={e} ctx={ctx} big={!compact} />
        <Details e={e} ctx={ctx} />
      </p>
      <p className="culture-card-meta">
        <span className="culture-time">{range(e)}</span>
        <Mark e={e} ctx={ctx} />
        {compact ? <span className="culture-left">{ctx.tx('minutesLeft', left)}</span> : null}
      </p>
      <Note e={e} />
      {compact ? null : <p className="culture-left">{ctx.tx('minutesLeft', left)}</p>}
      <div className="culture-bar" aria-hidden="true">
        <div className="culture-bar-fill" style={{ width: `${done}%` }} />
      </div>
    </li>
  );
}

function Upcoming({ e, ctx, off = false }: { e: CultureEntry; ctx: Ctx; off?: boolean }) {
  return (
    <li className={off || isOffShow(e.status) ? 'culture-up is-off' : 'culture-up'}>
      <p className="culture-card-line">
        <Title e={e} ctx={ctx} />
        <Details e={e} ctx={ctx} />
      </p>
      <p className="culture-card-meta">
        <span className="culture-time">{range(e)}</span>
        <Mark e={e} ctx={ctx} />
      </p>
      <Note e={e} />
    </li>
  );
}

const More = ({ n, ctx }: { n: number; ctx: Ctx }) =>
  n > 0 ? <li className="culture-more">{ctx.tx('more', n)}</li> : null;

function dayLabel(row: PosterRow, ctx: Ctx, locale: string): string {
  if (row.offset === 0) return ctx.tx('today');
  if (row.offset === 1) return ctx.tx('tomorrow');
  return dateText(new Date(`${row.date}T12:00:00Z`), CLINIC_TZ, locale);
}

function PosterItem({
  row,
  ctx,
  live,
  locale,
  head,
}: {
  row: PosterRow;
  ctx: Ctx;
  live: boolean;
  locale: string;
  /** The day heading above the row: the first row of a day and the first one of every page. */
  head: boolean;
}) {
  const e = row.entry;
  return (
    <li
      aria-current={live ? 'true' : undefined}
      className={['culture-li', live ? 'is-now' : '', isOffShow(e.status) ? 'is-off' : '']
        .filter(Boolean)
        .join(' ')}
    >
      {head ? <span className="culture-day-head">{dayLabel(row, ctx, locale)}</span> : null}
      <span className="culture-li-time">
        {live ? (
          <span className="culture-now-badge">
            <span aria-hidden="true">▶ </span>
            {ctx.tx('now')}
          </span>
        ) : null}
        <span className="culture-time">{range(e)}</span>
      </span>
      <span className="culture-li-main">
        <span className="culture-li-title">
          <Title e={e} ctx={ctx} />
        </span>
        <Details e={e} ctx={ctx} />
        <Note e={e} />
      </span>
      <Mark e={e} ctx={ctx} />
    </li>
  );
}

/** The poster: as many items as the real height holds, the next page after a while. Nothing is cut. */
function Poster({
  rows,
  nowIds,
  ctx,
  locale,
  pagerSlot,
  seconds,
  maxRows,
  deps,
}: {
  rows: readonly PosterRow[];
  nowIds: ReadonlySet<string>;
  ctx: Ctx;
  locale: string;
  pagerSlot: HTMLElement | null | undefined;
  seconds: number;
  maxRows: number | undefined;
  deps: readonly unknown[];
}) {
  const area = useRef<HTMLDivElement>(null);
  const measure = useRef<HTMLOListElement>(null);
  const counts = useFitRows(
    rows.length,
    maxRows ?? LIST_ROWS,
    area,
    measure,
    '.culture-li',
    deps,
    maxRows,
  );
  const page = usePage(seconds, counts);
  const shown = pageSlice(rows, counts, page);
  const multi = rows.some((r) => r.offset > 0);
  const item = (r: PosterRow, live: boolean, head: boolean) => (
    <PosterItem
      key={`${r.date}-${keyOf(r.entry)}`}
      row={r}
      ctx={ctx}
      live={live}
      locale={locale}
      head={head}
    />
  );
  // The invisible copy is only measured, so it is built again only when the rows, the texts or the language
  // change (not at every tick). Every row carries a heading there: a page may start with any row, so the
  // measure is on the safe side.
  const measured = useMemo(
    () => rows.map((r) => item(r, false, multi)),
    [rows, ctx, locale, multi],
  );
  return (
    <>
      <div className="sector-area" ref={area}>
        <ol className="culture-list" data-testid="culture-list">
          {shown.map((r, i) =>
            item(
              r,
              r.offset === 0 && nowIds.has(keyOf(r.entry)),
              multi && (i === 0 || shown[i - 1]!.date !== r.date),
            ),
          )}
        </ol>
        <ol className="culture-list sector-measure" ref={measure} aria-hidden="true">
          {measured}
        </ol>
      </div>
      <SectorPager page={page} pages={counts.length} slot={pagerSlot} />
    </>
  );
}

function Holiday({ title, ctx }: { title: { text: string; attrs: object } | null; ctx: Ctx }) {
  return (
    <div className="culture-holiday" role="status" data-testid="culture-holiday">
      <p className="culture-holiday-title" {...(title?.attrs ?? {})}>
        {title?.text}
      </p>
      <p className="culture-holiday-sub">{ctx.tx('holiday')}</p>
    </div>
  );
}

function DayView({
  cp,
  venue,
  ms,
  ctx,
  locale,
  pagerSlot,
  seconds,
  maxRows,
  deps,
}: {
  cp: PlayerCulture;
  venue: string | null;
  ms: number;
  ctx: Ctx;
  locale: string;
  pagerSlot: HTMLElement | null | undefined;
  seconds: number;
  maxRows: number | undefined;
  deps: readonly unknown[];
}) {
  const { field } = useI18n();
  const tt = useMemo(() => cultureTimetableOf(cp), [cp]);
  // Computed again only when the minute (the clock ticks per minute, see `useMoment`), the poster or the hall change.
  const day = useMemo(() => cultureBoardDay(tt, venue, ms, cp.hz), [tt, venue, ms, cp.hz]);
  const { minutes } = kyivMoment(ms);
  const live = day.now.current;
  const off = day.entries.filter((e) => isOffShow(e.status) && covers(e, minutes));
  const allOff = day.entries.length > 0 && day.entries.every((e) => isOffShow(e.status));
  const status =
    day.entries.length === 0
      ? ctx.tx('noShows')
      : allOff
        ? ctx.tx('allCancelled')
        : day.now.state === 'none'
          ? ctx.tx('noShows')
          : day.now.state === 'after'
            ? ctx.tx('showsOver')
            : day.now.state === 'before'
              ? ctx.tx('notStarted')
              : day.now.state === 'break'
                ? ctx.tx('breakNow')
                : null;
  const nowIds = new Set(live.map(keyOf));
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
  const holidayTitle = day.holiday ? field(day.holiday.tr, 'title', day.holiday.title) : null;
  return (
    <div className="culture-day culture-view" data-testid="culture-view">
      <div className="culture-left-col">
        {day.holiday ? (
          <Holiday title={holidayTitle} ctx={ctx} />
        ) : (
          <>
            <section
              ref={nowBox}
              className={
                nowFit.tight
                  ? 'culture-card culture-card-now is-tight'
                  : 'culture-card culture-card-now'
              }
              aria-label={venue === null ? ctx.tx('nowAll') : ctx.tx('nowHall')}
              data-testid="culture-now"
            >
              <h2 className="culture-card-title">
                {venue === null ? ctx.tx('nowAll') : ctx.tx('nowHall')}
              </h2>
              {cards.length > 0 ? (
                <ul className="culture-stack">
                  {shownNow.map((e) =>
                    nowIds.has(keyOf(e)) ? (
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
              {status ? <p className="culture-status">{status}</p> : null}
              {day.now.state === 'break' || day.now.state === 'before' ? (
                day.now.minutesLeft !== null ? (
                  <p className="culture-left">{ctx.tx('startsIn', day.now.minutesLeft)}</p>
                ) : null
              ) : null}
            </section>
            <section
              ref={nextBox}
              className={
                nextFit.tight
                  ? 'culture-card culture-card-next is-tight'
                  : 'culture-card culture-card-next'
              }
              aria-label={ctx.tx('next')}
              data-testid="culture-next"
            >
              <h2 className="culture-card-title">{ctx.tx('next')}</h2>
              {next.length > 0 ? (
                <ul className="culture-stack">
                  {shownNext.map((e) => (
                    <Upcoming key={keyOf(e)} e={e} ctx={ctx} />
                  ))}
                  <More n={next.length - shownNext.length} ctx={ctx} />
                </ul>
              ) : (
                <p className="culture-status">{ctx.tx('noNext')}</p>
              )}
            </section>
          </>
        )}
      </div>
      <div className="culture-right-col">
        <h2 className="culture-list-title">
          {cp.hz > 1 ? ctx.tx('posterDays') : ctx.tx('poster')}
        </h2>
        {day.poster.length > 0 ? (
          <Poster
            rows={day.poster}
            nowIds={nowIds}
            ctx={ctx}
            locale={locale}
            pagerSlot={pagerSlot}
            seconds={seconds}
            maxRows={maxRows}
            deps={deps}
          />
        ) : (
          <p className="culture-status">{cp.hz > 1 ? ctx.tx('noShowsAhead') : ctx.tx('noShows')}</p>
        )}
        {cp.cut ? (
          <p className="culture-status culture-cut" role="status">
            {ctx.tx('cut')}
          </p>
        ) : null}
      </div>
    </div>
  );
}

export default function CultureBoard({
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
  const parsed = useMemo(() => playerCultureSchema.safeParse(state.culture), [state.culture]);
  const cp = parsed.success ? parsed.data : null;
  const ms = useMoment(now);
  const tx: Texts = useMemo(() => (key, arg) => cultureText(code, key, arg), [code]);
  const clock = useMemo(() => now, [now]);
  const own = cp && cp.own !== null ? cp.venues[cp.own] : undefined;
  const missing = state.culture === undefined || state.culture === null;
  const place = !cp
    ? tx(missing ? 'noAccess' : 'noData')
    : own
      ? field(own.tr, 'name', own.name).text
      : tx('allVenues');
  const ctx = useMemo<Ctx | null>(
    () => (cp ? { cp, tx, showHall: cp.own === null } : null),
    [cp, tx],
  );
  const maxRows = state.boardView?.rowsPerPage;
  const seconds = state.boardView?.pageSeconds ?? PAGE_SECONDS;
  // What changes the room the lists have: the language (other wrapping), the letters, a ticker, the data.
  const deps = [code, state.look.largeText, state.ticker, state.organization.board, state.culture];
  return (
    <SectorFrame
      kind="culture"
      state={state}
      now={clock}
      place={place}
      subtitleFallback={tx('schedule')}
    >
      {!cp ? (
        <p className="culture-status" role="status">
          {tx(missing ? 'noAccess' : 'noData')}
        </p>
      ) : !ctx ? null : cp.own === null && cp.venues.length === 0 ? (
        <p className="culture-status" role="status">
          {tx('noVenues')}
        </p>
      ) : (
        <DayView
          cp={cp}
          venue={cp.own === null ? null : String(cp.own)}
          ms={ms}
          ctx={ctx}
          locale={locale}
          pagerSlot={pagerSlot}
          seconds={seconds}
          maxRows={maxRows}
          deps={deps}
        />
      )}
    </SectorFrame>
  );
}
