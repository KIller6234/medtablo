// The board of the product `transport` (ADR 0054): the next departures of a stop (or of all stops) with a state
// WORD for each, a card "next departure" above and the list below. A lazy chunk: nothing here is part of the main
// bundle of the player. Everything is computed from the compact state of `state.transport` and the corrected
// clock, so it needs no network between two refreshes and works from the offline cache.
import {
  TRANSPORT_KINDS,
  byPlatform,
  kyivMoment,
  playerTransportSchema,
  transportBoard,
  transportText,
  transportTimetableOf,
  type PlayerState,
  type PlayerTransport,
  type TransportBoardKey,
  type TransportEntry,
} from '@medtablo/shared';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PAGE_SECONDS } from '../config.js';
import { useI18n } from '../i18n.js';
import { SectorPager } from '../sector/Pager.js';
import { SectorFrame } from '../sector/SectorFrame.js';
import { useFitRows } from '../sector/useFitRows.js';
import { useMoment } from '../sector/useMoment.js';
import { pageSlice, pageStart } from '../board/paginate.js';
import { usePage } from '../board/usePage.js';
import './transport.css';

/** The most pages the board turns through; the farther departures are not shown (they are far ahead anyway). */
const MAX_PAGES = 4;
/** With so few rows on the first page the card "next departure" is hidden and the first row is marked instead. */
const CARD_MIN_ROWS = 3;

type Texts = (key: TransportBoardKey, arg?: number | string) => string;
type FieldOf = ReturnType<typeof useI18n>['field'];
interface Ctx {
  tp: PlayerTransport;
  tx: Texts;
  showStop: boolean;
  today: string;
}

const KIND_KEY = {
  bus: 'kindBus',
  train: 'kindTrain',
  tram: 'kindTram',
  metro: 'kindMetro',
  other: 'kindOther',
} as const satisfies Record<(typeof TRANSPORT_KINDS)[number], TransportBoardKey>;

/** The state of a departure is always a word (a colour never carries it alone). */
function statusWord(e: TransportEntry, tx: Texts): string {
  switch (e.status) {
    case 'boarding':
      return tx('statusBoarding');
    case 'departed':
      return tx('statusDeparted');
    case 'delayed':
      return tx('statusDelayed', e.delayMin ?? 0);
    case 'cancelled':
      return tx('statusCancelled');
    case 'arrived':
      return tx('statusArrived');
    default:
      return tx('statusScheduled');
  }
}

const isDead = (e: TransportEntry) => e.status === 'cancelled';
const isGone = (e: TransportEntry) => e.status === 'departed' || e.status === 'arrived';

function Dash({ tx }: { tx: Texts }) {
  return (
    <>
      <span aria-hidden="true">—</span>
      <span className="sr-only">{tx('noPlatform')}</span>
    </>
  );
}

/** The time of a departure: the planned one, and for a delayed one (also after it left) the new time with the old one struck out. */
function Time({ e, ctx }: { e: TransportEntry; ctx: Ctx }) {
  const late = !isDead(e) && e.expected !== e.time;
  const nextDay = kyivMoment(e.ms).date !== ctx.today;
  return (
    <span className="transport-time">
      <span className={isDead(e) ? 'transport-time-main is-old' : 'transport-time-main'}>
        {late ? e.expected : e.time}
      </span>
      {late ? (
        <span className="transport-was">
          <span className="sr-only">{ctx.tx('planned')} </span>
          <s>{e.time}</s>
        </span>
      ) : null}
      {nextDay ? <span className="transport-nextday">{ctx.tx('nextDay')}</span> : null}
    </span>
  );
}

function RouteCell({ e, ctx, field }: { e: TransportEntry; ctx: Ctx; field: FieldOf }) {
  const route = ctx.tp.routes[Number(e.routeId)];
  if (!route) {
    return (
      <div className="transport-cell">
        <span aria-hidden="true">—</span>
        <span className="sr-only">{ctx.tx('noDirection')}</span>
      </div>
    );
  }
  const name = field(route.tr, 'name', route.name);
  const kind = ctx.tx(KIND_KEY[TRANSPORT_KINDS[route.k ?? 0] ?? 'bus']);
  const stop = ctx.showStop ? ctx.tp.stops[Number(e.stopId)] : undefined;
  const stopName = stop ? field(stop.tr, 'name', stop.name) : null;
  return (
    <div className="transport-cell">
      <span className="transport-route" {...name.attrs}>
        {name.text}
      </span>
      <span className="transport-carrier">
        <span className="transport-kind">{kind}</span>
        {route.c ? ` · ${route.c}` : ''}
      </span>
      {stopName ? (
        <span className="transport-stop" {...stopName.attrs}>
          {stopName.text}
        </span>
      ) : null}
    </div>
  );
}

function Destination({ e, ctx, field }: { e: TransportEntry; ctx: Ctx; field: FieldOf }) {
  const route = ctx.tp.routes[Number(e.routeId)];
  const dest = route?.d ? field(route.tr, 'destination', route.d) : null;
  const note = e.note ? field(e.tr, 'note', e.note) : null;
  return (
    <div className="transport-cell">
      {dest ? (
        <span className="transport-dest" {...dest.attrs}>
          {dest.text}
        </span>
      ) : (
        <span className="transport-dash">
          <span aria-hidden="true">—</span>
          <span className="sr-only">{ctx.tx('noDirection')}</span>
        </span>
      )}
      {note ? (
        <span className="transport-note" {...note.attrs}>
          {note.text}
        </span>
      ) : null}
    </div>
  );
}

function Status({ e, ctx }: { e: TransportEntry; ctx: Ctx }) {
  const soon = e.soon && !isDead(e) && !isGone(e);
  return (
    <span className="transport-state">
      <span className={`transport-mark transport-mark-${e.status}`}>{statusWord(e, ctx.tx)}</span>
      {soon ? <span className="transport-soon">{ctx.tx('soon')}</span> : null}
      {soon ? <span className="transport-in">{ctx.tx('in', e.minutesUntil)}</span> : null}
    </span>
  );
}

const groupLabel = (platform: string, tx: Texts) =>
  platform === '' ? tx('platformUnknown') : tx('platformGroup', platform);

function Rows({
  entries,
  grouped,
  ctx,
  field,
  pagerSlot,
  seconds,
  maxRows,
  deps,
  lead,
  onFirstPage,
}: {
  entries: readonly TransportEntry[];
  grouped: boolean;
  ctx: Ctx;
  field: FieldOf;
  pagerSlot: HTMLElement | null | undefined;
  seconds: number;
  maxRows: number;
  deps: readonly unknown[];
  /** The key of the departure to mark as the next one (when the card above is hidden). */
  lead: string | null;
  /** How many rows the first page holds: the card gives way when that is too few. */
  onFirstPage: (rows: number, total: number) => void;
}) {
  const area = useRef<HTMLDivElement>(null);
  const measure = useRef<HTMLTableElement>(null);
  const fitted = useFitRows(
    entries.length,
    maxRows,
    area,
    measure,
    '.transport-row',
    deps,
    maxRows,
  );
  // A board is read in passing: never more than MAX_PAGES pages (the rest is cut, the departures are a rolling list).
  const counts = useMemo(() => fitted.slice(0, MAX_PAGES), [fitted]);
  const first = counts[0] ?? 0;
  const total = entries.length;
  useEffect(() => onFirstPage(first, total), [first, total, onFirstPage]);
  const page = usePage(seconds, counts);
  const shown = pageSlice(entries, counts, page);
  const start = pageStart(counts, page);
  const { tx } = ctx;
  const head = (
    <thead>
      <tr>
        <th scope="col">{tx('colTime')}</th>
        <th scope="col">{tx('colRoute')}</th>
        <th scope="col">{tx('colDirection')}</th>
        <th scope="col">{tx('colPlatform')}</th>
        <th scope="col">{tx('colStatus')}</th>
      </tr>
    </thead>
  );
  // `before` is the row above the first of the list. A group heading stands where a group really starts (a page that
  // begins inside a group has the platform in its column), so the measured copy and the page are the same height.
  const body = (list: readonly TransportEntry[], before: TransportEntry | undefined) =>
    list.map((e, i) => {
      const prev = i === 0 ? before : list[i - 1];
      const heading =
        grouped && (prev === undefined || prev.platform !== e.platform)
          ? groupLabel(e.platform, tx)
          : null;
      const cls = [
        'transport-row',
        isDead(e) ? 'is-cancelled' : '',
        isGone(e) ? 'is-gone' : '',
        e.soon && !isDead(e) && !isGone(e) ? 'is-soon' : '',
        e.status === 'delayed' ? 'is-delayed' : '',
        e.key === lead ? 'is-lead' : '',
      ]
        .filter(Boolean)
        .join(' ');
      return (
        <tbody key={e.key} className={cls}>
          {heading ? (
            <tr className="transport-group">
              <th scope="colgroup" colSpan={5}>
                {heading}
              </th>
            </tr>
          ) : null}
          <tr>
            <td>
              <Time e={e} ctx={ctx} />
            </td>
            <td>
              <RouteCell e={e} ctx={ctx} field={field} />
            </td>
            <td>
              <Destination e={e} ctx={ctx} field={field} />
            </td>
            <td className="transport-platform">{e.platform ? e.platform : <Dash tx={tx} />}</td>
            <td>
              <Status e={e} ctx={ctx} />
            </td>
          </tr>
        </tbody>
      );
    });
  // The invisible copy is only measured: built again only when the rows, the texts or the language change.
  const measured = useMemo(() => body(entries, undefined), [entries, ctx, grouped, field]);
  return (
    <>
      <div className="sector-area" ref={area}>
        <table className="transport-table" data-testid="transport-list">
          <caption className="sr-only">{tx('listLabel')}</caption>
          {head}
          {body(shown, start > 0 ? entries[start - 1] : undefined)}
        </table>
        <table className="transport-table sector-measure" ref={measure} aria-hidden="true">
          {head}
          {measured}
        </table>
      </div>
      <SectorPager page={page} pages={counts.length} slot={pagerSlot} />
    </>
  );
}

/** The big card: the departure a passenger most likely waits for. */
function NextCard({ e, ctx, field }: { e: TransportEntry; ctx: Ctx; field: FieldOf }) {
  const route = ctx.tp.routes[Number(e.routeId)];
  const name = route ? field(route.tr, 'name', route.name) : null;
  const dest = route?.d ? field(route.tr, 'destination', route.d) : null;
  const late = e.expected !== e.time;
  const note = e.note ? field(e.tr, 'note', e.note) : null;
  return (
    <section className="transport-next" aria-label={ctx.tx('next')} data-testid="transport-next">
      <h2 className="transport-next-title">{ctx.tx('next')}</h2>
      <p className="transport-next-line">
        <span className="transport-next-time">{late ? e.expected : e.time}</span>
        <span className="transport-next-name" {...(name?.attrs ?? {})}>
          {name?.text}
        </span>
      </p>
      <p className="transport-next-meta">
        {dest ? (
          <span className="transport-next-dest" {...dest.attrs}>
            {dest.text}
          </span>
        ) : null}
        <span className="transport-next-platform">
          {ctx.tx('colPlatform')}: {e.platform ? e.platform : <Dash tx={ctx.tx} />}
        </span>
        <Status e={e} ctx={ctx} />
      </p>
      {note ? (
        <p className="transport-next-note" {...note.attrs}>
          {note.text}
        </p>
      ) : null}
    </section>
  );
}

function View({
  tp,
  ms,
  ctx,
  field,
  pagerSlot,
  seconds,
  maxRows,
  deps,
}: {
  tp: PlayerTransport;
  ms: number;
  ctx: Ctx;
  field: FieldOf;
  pagerSlot: HTMLElement | null | undefined;
  seconds: number;
  maxRows: number | undefined;
  deps: readonly unknown[];
}) {
  const tt = useMemo(() => transportTimetableOf(tp), [tp]);
  const stopId = tp.own === null ? null : String(tp.own);
  const board = useMemo(
    () => transportBoard(tt, stopId, ms, { horizonHours: tp.hz, soonMin: tp.soon }),
    [tt, stopId, ms, tp.hz, tp.soon],
  );
  const grouped = tp.g === 1;
  const all = useMemo(
    () => (grouped ? byPlatform(board.entries) : board.entries),
    [board.entries, grouped],
  );
  const rows = Math.min(tp.ps, maxRows ?? tp.ps);
  // The card shows the next departure, so the list does not repeat it (a reader would hear it twice). When the page
  // is so short that the card eats the list, the card gives way and the first row is marked instead.
  const [slim, setSlim] = useState(false);
  useEffect(() => setSlim(false), [tp, rows, ...deps]);
  // Only when the list is longer than its first page: a short list that fits whole keeps the card.
  const onFirstPage = useCallback((n: number, total: number) => {
    if (n > 0 && n < CARD_MIN_ROWS && total > n) setSlim(true);
  }, []);
  const card = board.next && !slim ? board.next : null;
  // Only the rows the pages can show are built and measured (the invisible copy stays small whatever the timetable).
  const entries = useMemo(
    () => (card ? all.filter((e) => e.key !== card.key) : all).slice(0, rows * MAX_PAGES),
    [all, card, rows],
  );
  const holidayTitle = board.holiday ? field(board.holiday.tr, 'title', board.holiday.title) : null;
  return (
    <div className="transport-view" data-testid="transport-view">
      {board.holiday ? (
        <div className="transport-holiday" role="status" data-testid="transport-holiday">
          <p className="transport-holiday-title" {...(holidayTitle?.attrs ?? {})}>
            {holidayTitle?.text}
          </p>
          <p className="transport-holiday-sub">{ctx.tx('holiday')}</p>
        </div>
      ) : (
        <Fragment>
          {card ? <NextCard e={card} ctx={ctx} field={field} /> : null}
          {entries.length > 0 ? (
            <Rows
              entries={entries}
              grouped={grouped}
              ctx={ctx}
              field={field}
              pagerSlot={pagerSlot}
              seconds={seconds}
              maxRows={rows}
              deps={deps}
              lead={slim && board.next ? board.next.key : null}
              onFirstPage={onFirstPage}
            />
          ) : card ? null : (
            <p className="transport-status" role="status">
              {ctx.tx('noDeparturesAhead')}
            </p>
          )}
        </Fragment>
      )}
      {tp.cut ? (
        <p className="transport-status transport-cut" role="status">
          {ctx.tx('cut')}
        </p>
      ) : null}
    </div>
  );
}

export default function TransportBoard({
  state,
  now = () => new Date(),
  pagerSlot,
}: {
  state: PlayerState;
  now?: () => Date;
  pagerSlot?: HTMLElement | null;
}) {
  const { code, field } = useI18n();
  // Parsed again only when the block itself is a new object: the session keeps the same one between equal refreshes.
  const parsed = useMemo(() => playerTransportSchema.safeParse(state.transport), [state.transport]);
  const tp = parsed.success ? parsed.data : null;
  const ms = useMoment(now);
  const tx: Texts = useMemo(() => (key, arg) => transportText(code, key, arg), [code]);
  const clock = useMemo(() => now, [now]);
  const own = tp && tp.own !== null ? tp.stops[tp.own] : undefined;
  const missing = state.transport === undefined || state.transport === null;
  const place = !tp
    ? tx(missing ? 'noAccess' : 'noData')
    : own
      ? field(own.tr, 'name', own.name).text
      : tx('allStops');
  const today = kyivMoment(ms).date;
  const ctx = useMemo<Ctx | null>(
    () => (tp ? { tp, tx, showStop: tp.own === null, today } : null),
    [tp, tx, today],
  );
  const maxRows = state.boardView?.rowsPerPage;
  const seconds = state.boardView?.pageSeconds ?? PAGE_SECONDS;
  const deps = [
    code,
    state.look.largeText,
    state.ticker,
    state.organization.board,
    state.transport,
  ];
  return (
    <SectorFrame
      kind="transport"
      state={state}
      now={clock}
      place={place}
      subtitleFallback={tx('schedule')}
    >
      {!tp || !ctx ? (
        <p className="transport-status" role="status">
          {tx(missing ? 'noAccess' : 'noData')}
        </p>
      ) : tp.own === null && tp.stops.length === 0 ? (
        <p className="transport-status" role="status">
          {tx('noStops')}
        </p>
      ) : (
        <View
          tp={tp}
          ms={ms}
          ctx={ctx}
          field={field}
          pagerSlot={pagerSlot}
          seconds={seconds}
          maxRows={maxRows}
          deps={deps}
        />
      )}
    </SectorFrame>
  );
}
