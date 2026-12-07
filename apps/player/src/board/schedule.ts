import { DAYS_COUNT } from '@medtablo/shared';
import { kyivOffsetMinutes } from './kyivZone.js';

/** The clinic's time zone (CLAUDE.md: time is shown in Europe/Kyiv, whatever the device says). */
export const CLINIC_TZ = 'Europe/Kyiv';

/**
 * `Intl.DateTimeFormat` in the clinic zone that never throws. An old WebView may reject
 * `Europe/Kyiv` (only `Europe/Kiev` is known) or any zone: then the instant is shifted by the
 * EET/EEST rule and formatted as UTC. A zone other than the clinic one falls back to UTC.
 */
export function zonedFormat(
  d: Date,
  tz: string,
  locale: string,
  opts: Intl.DateTimeFormatOptions,
): string {
  const make = (zone: string, l: string) => new Intl.DateTimeFormat(l, { ...opts, timeZone: zone });
  const tryZones = tz === CLINIC_TZ ? [CLINIC_TZ, 'Europe/Kiev'] : [tz];
  for (const zone of tryZones) {
    try {
      return make(zone, locale).format(d);
    } catch {
      /* unknown zone: next candidate */
    }
  }
  const shifted = new Date(
    tz === CLINIC_TZ ? d.getTime() + kyivOffsetMinutes(d.getTime()) * 60_000 : d.getTime(),
  );
  try {
    return make('UTC', locale).format(shifted);
  } catch {
    return make('UTC', 'en-GB').format(shifted); // locale unknown to Intl
  }
}

const WEEKDAY: Record<string, number> = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };

/** Index of the day in the clinic's zone: 0 = Monday ... 4 = Friday, 5/6 = weekend. */
export function dayIndex(date: Date, tz: string = CLINIC_TZ): number {
  const name = zonedFormat(date, tz, 'en-US', { weekday: 'short' });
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
  zonedFormat(d, tz, locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

export const dateText = (d: Date, tz: string = CLINIC_TZ, locale = 'uk-UA') =>
  zonedFormat(d, tz, locale, { weekday: 'long', day: 'numeric', month: 'long' });
