// The days of the week of a departure as a bitmask (Monday = 1 ... Sunday = 64) and as text, in the cabinet and in
// the Excel file. Pure.
import { ALL_DAYS } from './limits.js';

export const dayBit = (weekday: number): number => 1 << (weekday - 1);
export const runsOnWeekday = (mask: number, weekday: number): boolean =>
  (mask & dayBit(weekday)) !== 0;

const SHORT = {
  uk: ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Нд'],
  en: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
} as const;
export const dayShortName = (weekday: number, lang: string): string =>
  (lang === 'en' ? SHORT.en : SHORT.uk)[weekday - 1] ?? '';

/** "Щодня", "Пн–Пт", "Пн, Ср, Сб–Нд": a run of three or more days is written as a range. */
export function daysText(mask: number, lang: string): string {
  const m = mask & ALL_DAYS;
  const en = lang === 'en';
  if (m === ALL_DAYS) return en ? 'Daily' : 'Щодня';
  const parts: string[] = [];
  let d = 1;
  while (d <= 7) {
    if (!runsOnWeekday(m, d)) {
      d++;
      continue;
    }
    let e = d;
    while (e < 7 && runsOnWeekday(m, e + 1)) e++;
    if (e - d >= 2) parts.push(`${dayShortName(d, lang)}–${dayShortName(e, lang)}`);
    else for (let i = d; i <= e; i++) parts.push(dayShortName(i, lang));
    d = e + 1;
  }
  return parts.join(', ');
}

const NAMES: Record<string, number> = {};
const put = (n: number, ...names: string[]) => names.forEach((x) => (NAMES[x] = n));
put(1, 'пн', 'пон', 'понеділок', 'mon', 'monday');
put(2, 'вт', 'вів', 'вівторок', 'tue', 'tues', 'tuesday');
put(3, 'ср', 'сер', 'середа', 'wed', 'wednesday');
put(4, 'чт', 'чет', 'четвер', 'thu', 'thur', 'thurs', 'thursday');
put(5, 'пт', 'пят', 'пятниця', 'fri', 'friday');
put(6, 'сб', 'суб', 'субота', 'sat', 'saturday');
put(7, 'нд', 'нед', 'неділя', 'sun', 'sunday');
for (const d of '1234567') NAMES[d] = Number(d);

const PHRASES: Record<string, number> = {
  щодня: ALL_DAYS,
  daily: ALL_DAYS,
  everyday: ALL_DAYS,
  'every day': ALL_DAYS,
  будні: 31,
  будній: 31,
  weekdays: 31,
  вихідні: 96,
  weekends: 96,
};

const clean = (s: string) =>
  s
    .toLowerCase()
    .replace(/[’ʼ'`]/g, '')
    .replace(/[–—−]/g, '-')
    .replace(/\s*-\s*/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/[.]/g, '')
    .trim();

/**
 * The mask of "Пн-Пт", "1,3,5", "Mon, Wed", "щодня", "12345", "Fri-Mon" (a range may wrap over Sunday); `null` when
 * the text names no day or something that is not a day. Short: at most 80 characters are read.
 */
export function parseDays(raw: string): number | null {
  if (raw.length > 80) return null;
  const s = clean(raw);
  if (s === '') return null;
  const phrase = PHRASES[s];
  if (phrase !== undefined) return phrase;
  let mask = 0;
  for (const token of s.split(/[,;/ ]+/).filter(Boolean)) {
    const direct = PHRASES[token];
    if (direct !== undefined) {
      mask |= direct;
      continue;
    }
    const range = token.split('-');
    if (range.length === 2) {
      const a = NAMES[range[0]!];
      const b = NAMES[range[1]!];
      if (a === undefined || b === undefined) return null;
      for (let d = a; ; d = (d % 7) + 1) {
        mask |= dayBit(d);
        if (d === b) break;
      }
      continue;
    }
    if (range.length > 2) return null;
    const one = NAMES[token];
    if (one !== undefined) {
      mask |= dayBit(one);
      continue;
    }
    // "12345": every digit is a day
    if (/^[1-7]{2,7}$/.test(token)) {
      for (const d of token) mask |= dayBit(Number(d));
      continue;
    }
    return null;
  }
  return mask === 0 ? null : mask;
}
