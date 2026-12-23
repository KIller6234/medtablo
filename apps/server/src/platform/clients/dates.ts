// Calendar days of Europe/Kyiv (`YYYY-MM-DD`). An access runs from the first instant of its first
// day to the last instant of its last day; the database keeps UTC.
const ZONE = 'Europe/Kyiv';

const parts = new Intl.DateTimeFormat('en-US', {
  timeZone: ZONE,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

/** The wall clock of Kyiv at an instant, written as if it were UTC (ms). */
function wallClock(instant: number): number {
  const p = Object.fromEntries(parts.formatToParts(instant).map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!);
}

const toDay = (utc: number): string => new Date(utc).toISOString().slice(0, 10);
const fromDay = (day: string): number => Date.parse(`${day}T00:00:00.000Z`);

export const kyivDay = (instant: Date | number): string => toDay(wallClock(Number(instant)));

/** A real day of the years an access may have. */
export function isDay(value: string): boolean {
  if (!/^20\d{2}-\d{2}-\d{2}$/.test(value)) return false;
  const at = fromDay(value);
  return !Number.isNaN(at) && toDay(at) === value;
}

/** `day` moved by `days` whole days (Kyiv calendar days: no clock-change issue, the day is a date). */
export const addDays = (day: string, days: number): string =>
  toDay(fromDay(day) + days * 24 * 3_600_000);

export const nextDay = (day: string): string => toDay(fromDay(day) + 24 * 3_600_000);

/** Kyiv midnight never falls into a clock change (they happen at 3 and 4 o'clock). */
export function startOfKyivDay(day: string): Date {
  const midnight = fromDay(day);
  const offset = (at: number) => wallClock(at) - at;
  const guess = midnight - offset(midnight);
  return new Date(midnight - offset(guess));
}

export const endOfKyivDay = (day: string): Date =>
  new Date(startOfKyivDay(nextDay(day)).getTime() - 1);

/** The same day `months` later; the last day of the month when there is no such day. */
export function addMonths(day: string, months: number): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const lastDay = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate();
  return toDay(Date.UTC(y, m - 1 + months, Math.min(d, lastDay)));
}
