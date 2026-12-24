// Calendar helpers shared by the sector products (education, sport): the Europe/Kyiv day, the ISO week and the
// continuous week parity. Pure functions of an instant: no clock, no Intl, so an old WebView gives the same
// answer and the tests run on a fixed time. Moved out of the education product unchanged (ADR 0052).

export const WEEK_KINDS = ['all', 'odd', 'even'] as const;
export type WeekKind = (typeof WEEK_KINDS)[number];

/** Days between two `YYYY-MM-DD` dates (b - a). */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

export interface KyivMoment {
  /** `YYYY-MM-DD` */
  date: string;
  /** Minutes since midnight. */
  minutes: number;
  /** 1 = Monday ... 7 = Sunday. */
  weekday: number;
}

/** The last Sunday of a month at 01:00 UTC (the moment Kyiv changes the clock), as epoch ms. */
function lastSundayUtc(year: number, month: number): number {
  const last = new Date(Date.UTC(year, month + 1, 0, 1));
  return last.getTime() - last.getUTCDay() * 86_400_000;
}

/** Offset of Europe/Kyiv from UTC in minutes: EEST (+180) between the last Sundays of March and October. */
export function kyivOffset(ms: number): number {
  const year = new Date(ms).getUTCFullYear();
  return ms >= lastSundayUtc(year, 2) && ms < lastSundayUtc(year, 9) ? 180 : 120;
}

export function kyivMoment(ms: number): KyivMoment {
  const shifted = new Date(ms + kyivOffset(ms) * 60_000);
  const date = shifted.toISOString().slice(0, 10);
  const minutes = shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
  const dow = shifted.getUTCDay();
  return { date, minutes, weekday: dow === 0 ? 7 : dow };
}

export const addDays = (date: string, n: number): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Weekday (1 = Monday) of a `YYYY-MM-DD` date. */
export function weekdayOf(date: string): number {
  const d = new Date(`${date}T00:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
}

/** ISO 8601 week number (the week with the first Thursday of the year is week 1). */
export function isoWeek(date: string): number {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7));
  const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1);
  return Math.ceil(((d.getTime() - yearStart) / 86_400_000 + 1) / 7);
}

/** Monday 2025-12-29, the first day of ISO week 1 of 2026: the fixed origin of the week count. */
const WEEK_ORIGIN_MS = Date.UTC(2025, 11, 29);

/**
 * Whole weeks since the origin Monday for the week of the date (negative before it). The count is continuous,
 * so a year with 53 ISO weeks does not put two odd weeks side by side (2026-W53 and 2027-W01).
 */
export function weekIndex(date: string): number {
  const d = new Date(`${date}T00:00:00Z`);
  const monday = d.getTime() - ((d.getUTCDay() || 7) - 1) * 86_400_000;
  return Math.round((monday - WEEK_ORIGIN_MS) / (7 * 86_400_000));
}

/**
 * `odd` (numerator) or `even` (denominator) for the week of the date. The weeks alternate without a break; they
 * agree with the ISO parity in 2026 (the origin) and `swapParity` turns them over for a school that counts the other way.
 */
export function weekKindOf(date: string, swapParity: boolean): Exclude<WeekKind, 'all'> {
  const odd = Math.abs(weekIndex(date) % 2) === 0;
  return odd !== swapParity ? 'odd' : 'even';
}

export const minutesOf = (hhmm: string): number => {
  const [h, m] = hhmm.split(':');
  return Number(h) * 60 + Number(m);
};

/**
 * The real instant (epoch ms) of a Kyiv wall-clock time on a date; `minutes` may be past 1440 (it rolls into the
 * next day). For a time that does not exist (the hour skipped when the clock goes forward) it is the same wall time
 * read with the winter offset; for a time that exists twice (clock goes back) it is the first one. Used where real
 * elapsed minutes matter (a departure that is "in 7 min" across the night of the change).
 */
export function kyivWallToMs(date: string, minutes: number): number {
  const wall = Date.parse(`${date}T00:00:00Z`) + minutes * 60_000;
  for (const offset of [180, 120]) {
    const ms = wall - offset * 60_000;
    if (kyivOffset(ms) === offset) return ms;
  }
  return wall - 120 * 60_000;
}
