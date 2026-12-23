// Derived data of the sport board (ADR 0052): the sessions of a venue on a date with the changes applied, which
// ones are going on and which come next. Pure functions of the data and an instant (the day is Europe/Kyiv,
// no Intl), so the tests run on a fixed time and an old WebView gives the same answer.
import { addDays, kyivMoment, weekKindOf, weekdayOf, type WeekKind } from '../common/calendar.js';
import { holidayIn, nowNextMany, type NowNextMany, type TimedEntry } from '../common/timeline.js';

type Tr = Record<string, Record<string, string | undefined> | undefined>;

export interface SportSessionRow {
  id: string;
  sectionId: string;
  venueId: string;
  weekday: number;
  start: string;
  end: string;
  coach: string;
  week: WeekKind;
  note: string;
  tr?: Tr;
}
export interface SportChangeRow {
  sessionId: string;
  date: string;
  cancelled: boolean;
  /** Another venue, or null = the same. */
  venueId: string | null;
  coach: string;
  /** `''` = the time is not changed. */
  start: string;
  end: string;
  note: string;
  tr?: Tr;
}
export interface SportHolidayRow {
  dateFrom: string;
  dateTo: string;
  title: string;
  tr?: Tr;
}
export interface SportTimetable {
  sessions: readonly SportSessionRow[];
  changes: readonly SportChangeRow[];
  holidays: readonly SportHolidayRow[];
  /** Flips which week is the odd one. */
  swapParity: boolean;
}

export type SportStatus = 'normal' | 'changed' | 'cancelled' | 'moved';
export interface SportEntry extends TimedEntry {
  sessionId: string;
  sectionId: string;
  /** The venue this entry is shown in (for a move: the old one with `moved`, the new one with `changed`). */
  venueId: string;
  start: string;
  end: string;
  coach: string;
  status: SportStatus;
  note: string;
  movedTo: string | null;
  movedFrom: string | null;
  tr?: Tr;
}

/**
 * The translations of an entry after a change: a field the change sets again loses the translations of the
 * session in every language (a new coach must not keep the old coach's English name); the translations the
 * change brings are added per language and field.
 */
function mergeTr(
  base: Tr | undefined,
  change: Tr | undefined,
  replaced: readonly string[],
): Tr | undefined {
  const out: Tr = {};
  for (const [lang, fields] of Object.entries(base ?? {})) {
    if (!fields) continue;
    const kept = Object.fromEntries(Object.entries(fields).filter(([f]) => !replaced.includes(f)));
    if (Object.keys(kept).length > 0) out[lang] = kept;
  }
  for (const [lang, fields] of Object.entries(change ?? {})) {
    if (fields) out[lang] = { ...(out[lang] ?? {}), ...fields };
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** The entries of a date, optionally of one venue; sorted by start, end, section. */
export function sportDayEntries(
  tt: SportTimetable,
  date: string,
  venueId: string | null,
): SportEntry[] {
  if (holidayIn(tt.holidays, date)) return [];
  const weekday = weekdayOf(date);
  const kind = weekKindOf(date, tt.swapParity);
  const changes = new Map<string, SportChangeRow>();
  for (const c of tt.changes) if (c.date === date) changes.set(c.sessionId, c);
  const out: SportEntry[] = [];
  for (const s of tt.sessions) {
    if (s.weekday !== weekday || (s.week !== 'all' && s.week !== kind)) continue;
    const c = changes.get(s.id);
    const base = { sessionId: s.id, sectionId: s.sectionId };
    const own = s.tr ? { tr: s.tr } : {};
    if (!c) {
      out.push({
        ...base,
        ...own,
        venueId: s.venueId,
        start: s.start,
        end: s.end,
        coach: s.coach,
        status: 'normal',
        note: s.note,
        movedTo: null,
        movedFrom: null,
      });
      continue;
    }
    if (c.cancelled) {
      const ctr = mergeTr(s.tr, c.tr, c.note ? ['note'] : []);
      out.push({
        ...base,
        ...(ctr ? { tr: ctr } : {}),
        venueId: s.venueId,
        start: s.start,
        end: s.end,
        coach: s.coach,
        status: 'cancelled',
        note: c.note || s.note,
        movedTo: null,
        movedFrom: null,
      });
      continue;
    }
    const to = c.venueId ?? s.venueId;
    const timed = c.start !== '' && c.end !== '';
    const mtr = mergeTr(s.tr, c.tr, [...(c.coach ? ['coach'] : []), ...(c.note ? ['note'] : [])]);
    const shared = {
      ...base,
      ...(mtr ? { tr: mtr } : {}),
      start: timed ? c.start : s.start,
      end: timed ? c.end : s.end,
      coach: c.coach || s.coach,
      note: c.note || s.note,
    };
    if (to !== s.venueId) {
      out.push({ ...shared, venueId: s.venueId, status: 'moved', movedTo: to, movedFrom: null });
      out.push({ ...shared, venueId: to, status: 'changed', movedTo: null, movedFrom: s.venueId });
    } else {
      out.push({
        ...shared,
        venueId: s.venueId,
        status: 'changed',
        movedTo: null,
        movedFrom: null,
      });
    }
  }
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return out
    .filter((e) => venueId === null || e.venueId === venueId)
    .sort(
      (a, b) =>
        cmp(a.start, b.start) ||
        cmp(a.end, b.end) ||
        cmp(a.sectionId, b.sectionId) ||
        cmp(a.sessionId, b.sessionId),
    );
}

export interface SportDay {
  date: string;
  holiday: SportHolidayRow | null;
  entries: SportEntry[];
  now: NowNextMany<SportEntry>;
}

/** Everything one venue (or all venues, `null`) needs at the instant `ms`. */
export function sportDay(tt: SportTimetable, venueId: string | null, ms: number): SportDay {
  const m = kyivMoment(ms);
  const entries = sportDayEntries(tt, m.date, venueId);
  return {
    date: m.date,
    holiday: holidayIn(tt.holidays, m.date),
    entries,
    now: nowNextMany(entries, m.minutes),
  };
}

/**
 * The day of several venues at once: the entries of the date are worked out ONCE and grouped by venue, so a board
 * with many halls does not walk the whole timetable for every row.
 */
export function sportVenueDays(
  tt: SportTimetable,
  ms: number,
  venueIds: readonly string[],
): { date: string; holiday: SportHolidayRow | null; days: Map<string, SportDay> } {
  const m = kyivMoment(ms);
  const holiday = holidayIn(tt.holidays, m.date);
  const all = sportDayEntries(tt, m.date, null);
  const by = new Map<string, SportEntry[]>();
  for (const e of all) {
    const list = by.get(e.venueId);
    if (list) list.push(e);
    else by.set(e.venueId, [e]);
  }
  const days = new Map<string, SportDay>();
  for (const id of venueIds) {
    const entries = by.get(id) ?? [];
    days.set(id, { date: m.date, holiday, entries, now: nowNextMany(entries, m.minutes) });
  }
  return { date: m.date, holiday, days };
}

/** The first date after `date` (within two weeks) with a session that really takes place; null if none. */
export function nextSessionDate(
  tt: SportTimetable,
  venueId: string | null,
  date: string,
): string | null {
  for (let i = 1; i <= 14; i++) {
    const d = addDays(date, i);
    if (
      sportDayEntries(tt, d, venueId).some((e) => e.status !== 'cancelled' && e.status !== 'moved')
    ) {
      return d;
    }
  }
  return null;
}

/** The age range of a section as text. Ukrainian for every language but English. */
export function ageText(lang: string, min: number | null, max: number | null): string {
  const en = lang === 'en';
  if (min === null && max === null) return '';
  if (min !== null && max !== null) {
    if (min === max) return en ? `age ${min}` : `${min} р.`;
    return en ? `ages ${min}–${max}` : `${min}–${max} р.`;
  }
  if (min !== null) return en ? `ages ${min}+` : `від ${min} р.`;
  return en ? `up to ${max}` : `до ${max} р.`;
}
