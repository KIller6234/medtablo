// Derived data of the education board (ADR 0051): which lessons a group has on a date, which one is
// going on and which one is next. Pure functions of the data and an instant: no clock, so the
// tests run on a fixed time and an old WebView gives the same answer. The school day is Europe/Kyiv.
import { daysBetween, type WeekKind } from '../common/calendar.js';

export interface TimetableBell {
  number: number;
  startTime: string;
  endTime: string;
}
export interface TimetableLesson {
  groupId: string;
  weekday: number;
  lessonNumber: number;
  subject: string;
  teacher: string;
  room: string;
  week: WeekKind;
  tr?: Record<string, Record<string, string | undefined> | undefined>;
}
export interface TimetableSubstitution {
  groupId: string;
  date: string;
  lessonNumber: number;
  cancelled: boolean;
  subject: string;
  teacher: string;
  room: string;
  note: string;
  tr?: Record<string, Record<string, string | undefined> | undefined>;
}
export interface TimetableHoliday {
  dateFrom: string;
  dateTo: string;
  title: string;
  tr?: Record<string, Record<string, string | undefined> | undefined>;
}
export interface Timetable {
  bells: readonly TimetableBell[];
  lessons: readonly TimetableLesson[];
  substitutions: readonly TimetableSubstitution[];
  holidays: readonly TimetableHoliday[];
  /** Flips which ISO week is the numerator. */
  swapParity: boolean;
}

export type EntryStatus = 'normal' | 'substituted' | 'cancelled';
export interface DayEntry {
  number: number;
  subject: string;
  teacher: string;
  room: string;
  /** `HH:MM` from the bell of the number; null when the bell is not set. */
  start: string | null;
  end: string | null;
  status: EntryStatus;
  note: string;
  tr?: Record<string, Record<string, string | undefined> | undefined>;
}

export {
  addDays,
  isoWeek,
  kyivMoment,
  kyivOffset,
  minutesOf,
  weekIndex,
  weekKindOf,
  weekdayOf,
  type KyivMoment,
} from '../common/calendar.js';
import { addDays, kyivMoment, minutesOf, weekKindOf, weekdayOf } from '../common/calendar.js';

export function holidayOn(tt: Pick<Timetable, 'holidays'>, date: string): TimetableHoliday | null {
  return tt.holidays.find((h) => h.dateFrom <= date && date <= h.dateTo) ?? null;
}

interface Index {
  bell: Map<number, TimetableBell>;
  lessons: Map<string, TimetableLesson[]>;
  subs: Map<string, TimetableSubstitution[]>;
}
const INDEXES = new WeakMap<Timetable, Index>();

const pushTo = <T>(map: Map<string, T[]>, key: string, value: T) => {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
};

/** Bells, lessons and substitutions by group, built once per timetable object (a board of 200 groups scans each row once). */
function indexOf(tt: Timetable): Index {
  const known = INDEXES.get(tt);
  if (known) return known;
  const index: Index = {
    bell: new Map(tt.bells.map((b) => [b.number, b])),
    lessons: new Map(),
    subs: new Map(),
  };
  for (const l of tt.lessons) pushTo(index.lessons, l.groupId, l);
  for (const s of tt.substitutions) pushTo(index.subs, s.groupId, s);
  INDEXES.set(tt, index);
  return index;
}

/** The lessons of one group on one date: parity, substitutions and holidays applied, sorted by number. */
export function dayEntries(tt: Timetable, groupId: string, date: string): DayEntry[] {
  if (holidayOn(tt, date)) return [];
  const kind = weekKindOf(date, tt.swapParity);
  const weekday = weekdayOf(date);
  const { bell, lessons: allLessons, subs: allSubs } = indexOf(tt);
  const lessons = allLessons.get(groupId) ?? [];
  const times = (n: number) => ({
    start: bell.get(n)?.startTime ?? null,
    end: bell.get(n)?.endTime ?? null,
  });
  const subs = new Map<number, TimetableSubstitution>();
  for (const s of allSubs.get(groupId) ?? []) {
    if (s.date === date) subs.set(s.lessonNumber, s);
  }
  const out: DayEntry[] = [];
  for (const l of lessons) {
    if (l.weekday !== weekday) continue;
    if (l.week !== 'all' && l.week !== kind) continue;
    if (subs.has(l.lessonNumber)) continue;
    out.push({
      number: l.lessonNumber,
      subject: l.subject,
      teacher: l.teacher,
      room: l.room,
      ...times(l.lessonNumber),
      status: 'normal',
      note: '',
      ...(l.tr ? { tr: l.tr } : {}),
    });
  }
  for (const s of subs.values()) {
    // A substitution of a slot where the group has no lesson that day (nothing to cancel) is not shown.
    const had = lessons.some(
      (l) =>
        l.weekday === weekday &&
        l.lessonNumber === s.lessonNumber &&
        (l.week === 'all' || l.week === kind),
    );
    if (s.cancelled && !had) continue;
    const base = lessons.find(
      (l) =>
        l.weekday === weekday &&
        l.lessonNumber === s.lessonNumber &&
        (l.week === 'all' || l.week === kind),
    );
    out.push({
      number: s.lessonNumber,
      // A cancelled lesson keeps the name it had, so the board can strike it through.
      subject: s.cancelled ? (base?.subject ?? s.subject) : s.subject,
      teacher: s.cancelled ? (base?.teacher ?? '') : s.teacher,
      room: s.cancelled ? (base?.room ?? '') : s.room,
      ...times(s.lessonNumber),
      status: s.cancelled ? 'cancelled' : 'substituted',
      note: s.note,
      ...(s.cancelled && base?.tr ? { tr: base.tr } : s.tr ? { tr: s.tr } : {}),
    });
  }
  return out.sort(
    (a, b) => a.number - b.number || (a.subject < b.subject ? -1 : a.subject > b.subject ? 1 : 0),
  );
}

export type NowState = 'during' | 'break' | 'before' | 'after' | 'none';
export interface NowNext {
  state: NowState;
  current: DayEntry | null;
  next: DayEntry | null;
  /** Minutes until the current lesson ends (during) or the next one starts (break, before); null otherwise. */
  minutesLeft: number | null;
}

/**
 * Which lesson is going on and which one comes next. Only lessons with a bell and not cancelled count;
 * a lesson is "now" from its start minute up to (not including) its end minute.
 */
export function nowNext(entries: readonly DayEntry[], minutes: number): NowNext {
  const timed = entries
    .filter(
      (e): e is DayEntry & { start: string; end: string } =>
        e.start !== null && e.end !== null && e.status !== 'cancelled',
    )
    .map((e) => ({ e, from: minutesOf(e.start), to: minutesOf(e.end) }))
    .sort((a, b) => a.from - b.from);
  if (timed.length === 0) return { state: 'none', current: null, next: null, minutesLeft: null };
  const cur = timed.find((t) => t.from <= minutes && minutes < t.to);
  const upcoming = timed.find((t) => t.from > minutes);
  if (cur) {
    return {
      state: 'during',
      current: cur.e,
      next: upcoming?.e ?? null,
      minutesLeft: cur.to - minutes,
    };
  }
  if (upcoming) {
    const started = timed.some((t) => t.to <= minutes);
    return {
      state: started ? 'break' : 'before',
      current: null,
      next: upcoming.e,
      minutesLeft: upcoming.from - minutes,
    };
  }
  return { state: 'after', current: null, next: null, minutesLeft: null };
}

export interface GroupDay {
  date: string;
  holiday: TimetableHoliday | null;
  entries: DayEntry[];
  now: NowNext;
}

/** Everything one group card needs at the instant `ms`. */
export function groupDay(tt: Timetable, groupId: string, ms: number): GroupDay {
  const m = kyivMoment(ms);
  const entries = dayEntries(tt, groupId, m.date);
  return {
    date: m.date,
    holiday: holidayOn(tt, m.date),
    entries,
    now: nowNext(entries, m.minutes),
  };
}

/** The first date after `date` (within a week) on which the group has a lesson; null if none. */
export function nextLessonDate(tt: Timetable, groupId: string, date: string): string | null {
  for (let i = 1; i <= 7; i++) {
    const d = addDays(date, i);
    if (dayEntries(tt, groupId, d).length > 0) return d;
  }
  return null;
}

/** Whole days from `a` to `b`, re-exported for the boards that label "tomorrow". */
export { daysBetween };
