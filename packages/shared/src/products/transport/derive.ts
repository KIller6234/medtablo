// Derived data of the transport board (ADR 0054): which departures run on a date (weekday mask or one date), the
// changes of a date applied, the real time of a delayed one, and the list of the next departures of a stop. Pure
// functions of the data and an instant, so the tests run on a fixed time and an old WebView gives the same answer.
// Times are Kyiv wall clock; "in N min" is real elapsed time (`kyivWallToMs`), also across the night the clock changes.
import { addDays, kyivMoment, kyivWallToMs, minutesOf, weekdayOf } from '../common/calendar.js';
import { holidayIn } from '../common/timeline.js';
import { runsOnWeekday } from './days.js';
import { TRANSPORT_LIMITS as L, type TransportStatus } from './limits.js';

type Tr = Record<string, Record<string, string | undefined> | undefined>;

export interface TransportDepartureRow {
  id: string;
  routeId: string;
  stopId: string;
  platform: string;
  /** Weekday mask; 0 when the departure is one date. */
  days: number;
  /** The one date of a single departure, otherwise null. */
  date: string | null;
  time: string;
  arrive: string;
  status: TransportStatus;
  /** Set exactly when `status` is `delayed`. */
  delayMin: number | null;
  note: string;
  tr?: Tr;
}
export interface TransportChangeRow {
  departureId: string;
  date: string;
  /** `scheduled` = the status of the departure is not changed. */
  status: TransportStatus;
  delayMin: number | null;
  /** `''` = not changed. */
  platform: string;
  time: string;
  note: string;
  tr?: Tr;
}
export interface TransportHolidayRow {
  dateFrom: string;
  dateTo: string;
  title: string;
  tr?: Tr;
}
export interface TransportTimetable {
  departures: readonly TransportDepartureRow[];
  changes: readonly TransportChangeRow[];
  holidays: readonly TransportHolidayRow[];
}

export interface TransportEntry {
  /** Unique: the departure and the date it runs. */
  key: string;
  departureId: string;
  routeId: string;
  stopId: string;
  /** The planned date and time, as in the timetable (a change of time already applied). */
  date: string;
  time: string;
  arrive: string;
  /** When it really leaves (planned + delay), epoch ms, and as `HH:MM`; `dayShift` > 0 when that is after midnight. */
  ms: number;
  expected: string;
  dayShift: number;
  platform: string;
  /** The status the board shows: `departed` once the time has come, whatever was set before (except cancelled). */
  status: TransportStatus;
  delayMin: number | null;
  note: string;
  /** Leaves within the "soon" threshold and is still to go. */
  soon: boolean;
  /** Whole minutes until it leaves, never negative; 0 once it has left. */
  minutesUntil: number;
  tr?: Tr;
}

export interface TransportBoardOptions {
  /** How far ahead the list looks, in hours. */
  horizonHours: number;
  soonMin: number;
  /** How long a departure that has left stays in the list. */
  keepMin?: number;
}
export interface TransportBoard {
  date: string;
  holiday: TransportHolidayRow | null;
  /** Everything in the window, by time. A cancelled departure stays (it is news) until its planned time has passed. */
  entries: TransportEntry[];
  /** The first departure that is still to go and is not cancelled. */
  next: TransportEntry | null;
}

/** A finished or cancelled departure never counts as "next". */
export const isOffDeparture = (status: TransportStatus): boolean =>
  status === 'cancelled' || status === 'departed' || status === 'arrived';

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const hhmm = (minutes: number) =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/** Does the departure run on `date`? (A holiday is checked by the caller.) */
export const runsOn = (d: TransportDepartureRow, date: string): boolean =>
  d.date !== null ? d.date === date : runsOnWeekday(d.days, weekdayOf(date));

function entryOf(
  d: TransportDepartureRow,
  date: string,
  c: TransportChangeRow | undefined,
  now: number,
  soonMin: number,
): TransportEntry {
  const source = c !== undefined && c.status !== 'scheduled' ? c : d;
  const delay = source.status === 'delayed' ? (source.delayMin ?? 0) : 0;
  const time = c?.time || d.time;
  const planned = kyivWallToMs(date, minutesOf(time));
  const ms = planned + delay * 60_000;
  const moment = kyivMoment(ms);
  const gone = ms <= now;
  const status: TransportStatus =
    source.status === 'cancelled'
      ? 'cancelled'
      : source.status === 'arrived'
        ? 'arrived'
        : gone
          ? 'departed'
          : source.status;
  const live = status === 'scheduled' || status === 'delayed' || status === 'boarding';
  const until = Math.max(0, Math.ceil((ms - now) / 60_000));
  const note = c?.note || d.note;
  const noteTr = c?.note ? c.tr : d.tr;
  return {
    key: `${d.id}@${date}`,
    departureId: d.id,
    routeId: d.routeId,
    stopId: d.stopId,
    date,
    time,
    arrive: d.arrive,
    ms,
    expected: hhmm(moment.minutes),
    dayShift: Math.round(
      (Date.parse(`${moment.date}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / 86_400_000,
    ),
    platform: c?.platform || d.platform,
    status,
    delayMin: status === 'delayed' ? delay : null,
    note,
    soon: live && ms > now && ms - now <= soonMin * 60_000,
    minutesUntil: gone ? 0 : until,
    ...(noteTr ? { tr: noteTr } : {}),
  };
}

/**
 * The next departures of one stop (or of all, `stopId` null) at the instant `nowMs`: from `keepMin` minutes ago to
 * `horizonHours` ahead, by real time. A delay that crosses midnight is counted (the departure of 23:50 delayed by
 * 30 min leaves at 00:20 of the next day and is found on the board of that night); one that left stays `keepMin`
 * minutes as "departed"; a cancelled one stays until its planned time has passed.
 */
export function transportBoard(
  tt: TransportTimetable,
  stopId: string | null,
  nowMs: number,
  opts: TransportBoardOptions,
): TransportBoard {
  const keep = (opts.keepMin ?? L.keepMin) * 60_000;
  // The board works in whole minutes, as the clock of the board does.
  const now = Math.floor(nowMs / 60_000) * 60_000;
  const m = kyivMoment(now);
  const end = now + opts.horizonHours * 3_600_000;
  const last = kyivMoment(end).date;
  const rows = stopId === null ? tt.departures : tt.departures.filter((d) => d.stopId === stopId);
  const one = new Map<string, TransportDepartureRow[]>();
  const weekly: TransportDepartureRow[] = [];
  for (const d of rows) {
    if (d.date === null) weekly.push(d);
    else {
      const list = one.get(d.date);
      if (list) list.push(d);
      else one.set(d.date, [d]);
    }
  }
  const changes = new Map<string, TransportChangeRow>();
  for (const c of tt.changes) changes.set(`${c.departureId}@${c.date}`, c);
  const entries: TransportEntry[] = [];
  // From yesterday: a delay of up to 24 hours carries a departure of yesterday into today.
  for (let date = addDays(m.date, -1); date <= last; date = addDays(date, 1)) {
    if (holidayIn(tt.holidays, date)) continue;
    const day = [...weekly.filter((d) => runsOn(d, date)), ...(one.get(date) ?? [])];
    for (const d of day) {
      const c = changes.get(`${d.id}@${date}`);
      // Without a change and a delay the trip leaves at its planned time: outside the window it is dropped before
      // the (heavier) entry is built. Yesterday's rows are only needed when a delay can carry them into today.
      if (c === undefined && d.status !== 'delayed') {
        const at = kyivWallToMs(date, minutesOf(d.time));
        if (at < now - keep || at > end) continue;
      }
      const e = entryOf(d, date, c, now, opts.soonMin);
      const planned = kyivWallToMs(date, minutesOf(e.time));
      const at = e.status === 'cancelled' ? planned : e.ms;
      if (at >= now - keep && at <= end) entries.push(e);
    }
  }
  entries.sort(
    (a, b) =>
      a.ms - b.ms ||
      cmp(a.routeId, b.routeId) ||
      cmp(a.departureId, b.departureId) ||
      cmp(a.date, b.date),
  );
  return {
    date: m.date,
    holiday: holidayIn(tt.holidays, m.date),
    entries,
    next: entries.find((e) => !isOffDeparture(e.status)) ?? null,
  };
}

/** Platform names in the order a passenger reads them: 2 before 10, text after numbers, none last. */
export function platformOrder(a: string, b: string): number {
  if (a === b) return 0;
  if (a === '') return 1;
  if (b === '') return -1;
  const na = /^\d+$/.test(a);
  const nb = /^\d+$/.test(b);
  if (na && nb) return Number(a) - Number(b);
  if (na) return -1;
  if (nb) return 1;
  return a.localeCompare(b, 'uk');
}

/** The same entries grouped by platform (stable inside a group: by time). */
export function byPlatform(entries: readonly TransportEntry[]): TransportEntry[] {
  return [...entries].sort((a, b) => platformOrder(a.platform, b.platform) || a.ms - b.ms);
}

/** The first date after `date` (within two weeks) on which the departure runs, or null. */
export function nextRunDate(d: TransportDepartureRow, date: string): string | null {
  for (let i = 0; i <= 14; i++) {
    const day = addDays(date, i);
    if (runsOn(d, day)) return day;
  }
  return null;
}

/** Does a change fit its departure: the date is a day the departure runs. */
export const changeFits = (d: TransportDepartureRow, date: string): boolean => runsOn(d, date);
