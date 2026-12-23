// "Now / next" of timed entries, shared by the sector products (ADR 0052 item 8). Pure: the caller passes the
// minutes since midnight of the Kyiv day. Unlike a school lesson, several entries may run at once (a big hall).
import { minutesOf } from './calendar.js';

export interface TimedEntry {
  /** `HH:MM`; null when the entry has no time (it is never "now"). */
  start: string | null;
  end: string | null;
  status: string;
}
export type NowState = 'during' | 'break' | 'before' | 'after' | 'none';
export interface NowNextMany<T> {
  state: NowState;
  /** Every entry that runs at this minute, by start. */
  current: T[];
  /** Every entry that starts at the earliest start after this minute. */
  next: T[];
  /** Minutes until the first running entry ends (during), or until the next start (break, before); else null. */
  minutesLeft: number | null;
}

/** Statuses that never count as "now" or "next": the entry is off or has left this place. */
export const OFF_STATUSES: readonly string[] = ['cancelled', 'moved'];

export function nowNextMany<T extends TimedEntry>(
  entries: readonly T[],
  minutes: number,
  skip: readonly string[] = OFF_STATUSES,
): NowNextMany<T> {
  const timed = entries
    .filter((e) => e.start !== null && e.end !== null && !skip.includes(e.status))
    .map((e) => ({ e, from: minutesOf(e.start!), to: minutesOf(e.end!) }))
    .sort((a, b) => a.from - b.from || a.to - b.to);
  if (timed.length === 0) return { state: 'none', current: [], next: [], minutesLeft: null };
  const running = timed.filter((t) => t.from <= minutes && minutes < t.to);
  const future = timed.filter((t) => t.from > minutes);
  const nextFrom = future[0]?.from;
  const next =
    nextFrom === undefined ? [] : future.filter((t) => t.from === nextFrom).map((t) => t.e);
  if (running.length > 0) {
    return {
      state: 'during',
      current: running.map((t) => t.e),
      next,
      minutesLeft: Math.min(...running.map((t) => t.to)) - minutes,
    };
  }
  if (nextFrom !== undefined) {
    const started = timed.some((t) => t.to <= minutes);
    return {
      state: started ? 'break' : 'before',
      current: [],
      next,
      minutesLeft: nextFrom - minutes,
    };
  }
  return { state: 'after', current: [], next: [], minutesLeft: null };
}

/** The holiday that covers `date` (both ends included), or null. */
export function holidayIn<H extends { dateFrom: string; dateTo: string }>(
  holidays: readonly H[],
  date: string,
): H | null {
  return holidays.find((h) => h.dateFrom <= date && date <= h.dateTo) ?? null;
}
