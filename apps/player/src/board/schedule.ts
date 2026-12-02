import { DAYS_COUNT } from '@medtablo/shared';

/** The clinic's time zone (CLAUDE.md: time is shown in Europe/Kyiv, whatever the device says). */
export const CLINIC_TZ = 'Europe/Kyiv';

const WEEKDAY: Record<string, number> = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };

/** Index of the day in the clinic's zone: 0 = Monday ... 4 = Friday, 5/6 = weekend. */
export function dayIndex(date: Date, tz: string = CLINIC_TZ): number {
  const name = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: tz }).format(date);
  return WEEKDAY[name] ?? 0;
}

/** Column to highlight: a working day (Mon..Fri) or null on weekends. */
export function todayColumn(date: Date, tz: string = CLINIC_TZ): number | null {
  const i = dayIndex(date, tz);
  return i < DAYS_COUNT ? i : null;
}

export function pageCount(total: number, perPage: number): number {
  return Math.max(1, Math.ceil(total / Math.max(1, perPage)));
}

/** Rows of one page; the page number wraps around, so a counter can just keep growing. */
export function pageRows<T>(items: readonly T[], page: number, perPage: number): T[] {
  const per = Math.max(1, perPage);
  const p =
    ((page % pageCount(items.length, per)) + pageCount(items.length, per)) %
    pageCount(items.length, per);
  return items.slice(p * per, p * per + per);
}

export const timeText = (d: Date, tz: string = CLINIC_TZ, locale = 'uk-UA') =>
  new Intl.DateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: tz,
  }).format(d);

export const dateText = (d: Date, tz: string = CLINIC_TZ, locale = 'uk-UA') =>
  new Intl.DateTimeFormat(locale, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: tz,
  }).format(d);
