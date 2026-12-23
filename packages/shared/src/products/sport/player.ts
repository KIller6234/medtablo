// What a paired sport screen receives in `PlayerState.sport` (ADR 0052): compact, no row ids, no organization.
// Venues, sections and sessions are referred to by their index in the arrays.
import { z } from 'zod';
import { WEEK_KINDS, type WeekKind } from '../common/calendar.js';
import { SPORT_LIMITS as L } from './limits.js';
import type { SportTimetable } from './derive.js';

const str = (max: number) => z.string().max(max * 2);
const tr = z.record(z.string().max(16), z.record(z.string().max(16), z.string().max(400)));
const idx = z.number().int().min(0);
const time = z.string().max(5);
const date = z.string().length(10);

export const playerSportSchema = z.object({
  /** Index in `venues` of the venue of this screen; null = all venues. */
  own: idx.nullable(),
  venues: z
    .array(
      z.object({ name: str(L.venueName), cap: z.number().int().optional(), tr: tr.optional() }),
    )
    .max(L.venues),
  sections: z
    .array(
      z.object({
        name: str(L.sectionName),
        a: z.number().int().min(0).max(L.ageMax).optional(),
        b: z.number().int().min(0).max(L.ageMax).optional(),
        l: str(L.level).optional(),
        tr: tr.optional(),
      }),
    )
    .max(L.sections),
  sessions: z
    .array(
      z.object({
        k: idx,
        v: idx,
        d: z.number().int().min(1).max(7),
        f: time,
        e: time,
        c: str(L.coach).optional(),
        /** 0 = every week, 1 = odd, 2 = even. */
        w: z.number().int().min(0).max(2).optional(),
        o: str(L.note).optional(),
        tr: tr.optional(),
      }),
    )
    .max(L.sessions),
  changes: z
    .array(
      z.object({
        i: idx,
        date,
        x: z.literal(true).optional(),
        v: idx.optional(),
        c: str(L.coach).optional(),
        f: time.optional(),
        e: time.optional(),
        o: str(L.note).optional(),
        tr: tr.optional(),
      }),
    )
    .max(L.changes),
  holidays: z
    .array(z.object({ from: date, to: date, title: str(L.title), tr: tr.optional() }))
    .max(L.holidays),
  swap: z.literal(true).optional(),
});
export type PlayerSport = z.infer<typeof playerSportSchema>;

export const sportWeekCode = (w: WeekKind): number => WEEK_KINDS.indexOf(w);

/** The `SportTimetable` of the pure functions; ids of sessions, sections and venues are their indexes as text. */
export function sportTimetableOf(sp: PlayerSport): SportTimetable {
  return {
    swapParity: sp.swap === true,
    sessions: sp.sessions.map((s, i) => ({
      id: String(i),
      sectionId: String(s.k),
      venueId: String(s.v),
      weekday: s.d,
      start: s.f,
      end: s.e,
      coach: s.c ?? '',
      week: WEEK_KINDS[s.w ?? 0] ?? 'all',
      note: s.o ?? '',
      ...(s.tr ? { tr: s.tr } : {}),
    })),
    changes: sp.changes.map((c) => ({
      sessionId: String(c.i),
      date: c.date,
      cancelled: c.x === true,
      venueId: c.v === undefined ? null : String(c.v),
      coach: c.c ?? '',
      start: c.f ?? '',
      end: c.e ?? '',
      note: c.o ?? '',
      ...(c.tr ? { tr: c.tr } : {}),
    })),
    holidays: sp.holidays.map((h) => ({
      dateFrom: h.from,
      dateTo: h.to,
      title: h.title,
      ...(h.tr ? { tr: h.tr } : {}),
    })),
  };
}
