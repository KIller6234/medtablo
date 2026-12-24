// Derived data of the culture board (ADR 0053): the shows of a hall on a date, which ones are going on, which
// come next and the poster of the next days. Pure functions of the data and an instant (the day is Europe/Kyiv,
// no Intl), so the tests run on a fixed time and an old WebView gives the same answer.
import { addDays, kyivMoment, minutesOf } from '../common/calendar.js';
import { holidayIn, nowNextMany, type NowNextMany, type TimedEntry } from '../common/timeline.js';
import type { ShowStatus } from './limits.js';

type Tr = Record<string, Record<string, string | undefined> | undefined>;

export interface CultureShowRow {
  id: string;
  eventId: string;
  venueId: string;
  date: string;
  start: string;
  end: string;
  price: string;
  status: ShowStatus;
  note: string;
  tr?: Tr;
}
export interface CultureHolidayRow {
  dateFrom: string;
  dateTo: string;
  title: string;
  tr?: Tr;
}
export interface CultureTimetable {
  shows: readonly CultureShowRow[];
  holidays: readonly CultureHolidayRow[];
}

export interface CultureEntry extends TimedEntry {
  showId: string;
  eventId: string;
  venueId: string;
  date: string;
  start: string;
  end: string;
  price: string;
  status: ShowStatus;
  note: string;
  tr?: Tr;
}

/** A show that is off the stage: it never counts as "now" or "next" and the board strikes it through. */
export const isOffShow = (status: string): boolean => status === 'cancelled' || status === 'moved';

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const byTime = (a: CultureEntry, b: CultureEntry) =>
  cmp(a.start, b.start) ||
  cmp(a.end, b.end) ||
  cmp(a.eventId, b.eventId) ||
  cmp(a.showId, b.showId);

const entryOf = (s: CultureShowRow): CultureEntry => ({
  showId: s.id,
  eventId: s.eventId,
  venueId: s.venueId,
  date: s.date,
  start: s.start,
  end: s.end,
  price: s.price,
  status: s.status,
  note: s.note,
  ...(s.tr ? { tr: s.tr } : {}),
});

/** Shows grouped by date ONCE; every later question about a day reads its own bucket only. */
export function showsByDate(shows: readonly CultureShowRow[]): Map<string, CultureShowRow[]> {
  const out = new Map<string, CultureShowRow[]>();
  for (const s of shows) {
    const list = out.get(s.date);
    if (list) list.push(s);
    else out.set(s.date, [s]);
  }
  return out;
}

function dayFrom(
  buckets: ReadonlyMap<string, readonly CultureShowRow[]>,
  tt: CultureTimetable,
  date: string,
  venueId: string | null,
): CultureEntry[] {
  if (holidayIn(tt.holidays, date)) return [];
  const rows = buckets.get(date) ?? [];
  return rows
    .filter((s) => venueId === null || s.venueId === venueId)
    .map(entryOf)
    .sort(byTime);
}

/** The entries of a date, optionally of one hall; sorted by start, end, event. A closed day has none. */
export function cultureDayEntries(
  tt: CultureTimetable,
  date: string,
  venueId: string | null,
): CultureEntry[] {
  return dayFrom(showsByDate(tt.shows.filter((s) => s.date === date)), tt, date, venueId);
}

/**
 * The end of a show that has none: the start plus the duration of the event, capped at 23:59 (a show never
 * crosses midnight). Null when there is no duration or the result would not be later than the start.
 */
export function endFromDuration(
  start: string,
  durationMin: number | null | undefined,
): string | null {
  if (!durationMin || durationMin < 1) return null;
  const to = Math.min(minutesOf(start) + durationMin, 23 * 60 + 59);
  if (to <= minutesOf(start)) return null;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(Math.floor(to / 60))}:${p(to % 60)}`;
}

export interface PosterRow {
  /** 0 = today, 1 = tomorrow, ... */
  offset: number;
  date: string;
  entry: CultureEntry;
}
export interface CultureBoardDay {
  date: string;
  holiday: CultureHolidayRow | null;
  /** Today's entries of the hall (all of them, finished ones too). */
  entries: CultureEntry[];
  now: NowNextMany<CultureEntry>;
  /**
   * The poster: what is still to come today (a show that has ended is not in it) and every show of the
   * following days up to `horizon` days, closed days left out; cancelled and moved shows stay (they are news).
   */
  poster: PosterRow[];
}

/** Everything one hall (or all halls, `null`) needs at the instant `ms`: one pass over the shows by date. */
export function cultureBoardDay(
  tt: CultureTimetable,
  venueId: string | null,
  ms: number,
  horizon: number,
): CultureBoardDay {
  const m = kyivMoment(ms);
  const buckets = showsByDate(tt.shows);
  const entries = dayFrom(buckets, tt, m.date, venueId);
  const poster: PosterRow[] = [];
  const days = Math.max(1, Math.min(7, Math.floor(horizon)));
  for (let offset = 0; offset < days; offset++) {
    const date = offset === 0 ? m.date : addDays(m.date, offset);
    const list = offset === 0 ? entries : dayFrom(buckets, tt, date, venueId);
    for (const entry of list) {
      if (offset === 0 && minutesOf(entry.end) <= m.minutes) continue;
      poster.push({ offset, date, entry });
    }
  }
  return {
    date: m.date,
    holiday: holidayIn(tt.holidays, m.date),
    entries,
    now: nowNextMany(entries, m.minutes),
    poster,
  };
}
