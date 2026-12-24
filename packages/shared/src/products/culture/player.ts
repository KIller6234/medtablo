// What a paired culture screen receives in `PlayerState.culture` (ADR 0053): compact, no row ids, no
// organization. Halls, events and shows are referred to by their index in the arrays.
import { z } from 'zod';
import type { CultureTimetable } from './derive.js';
import { CULTURE_LIMITS as L, SHOW_STATUSES, type ShowStatus } from './limits.js';

const str = (max: number) => z.string().max(max * 2);
const tr = z.record(z.string().max(16), z.record(z.string().max(16), z.string().max(400)));
const idx = z.number().int().min(0);
const time = z.string().max(5);
const date = z.string().length(10);

export const playerCultureSchema = z.object({
  /** Index in `venues` of the hall of this screen; null = all halls. */
  own: idx.nullable(),
  /** Days of the poster (1..7). */
  hz: z.number().int().min(L.horizonMin).max(L.horizonMax),
  /** The list of shows was cut at the limit of the board: the board says that not everything is shown. */
  cut: z.literal(true).optional(),
  venues: z
    .array(
      z.object({ name: str(L.venueName), cap: z.number().int().optional(), tr: tr.optional() }),
    )
    .max(L.venues),
  events: z
    .array(
      z.object({
        t: str(L.eventTitle),
        k: str(L.kind).optional(),
        a: str(L.ageLimit).optional(),
        m: z.number().int().min(1).max(L.durationMax).optional(),
        d: str(L.description).optional(),
        tr: tr.optional(),
      }),
    )
    .max(L.events),
  shows: z
    .array(
      z.object({
        n: idx,
        v: idx,
        d: date,
        f: time,
        e: time,
        p: str(L.price).optional(),
        /** Index in `SHOW_STATUSES`; absent = scheduled. */
        s: z
          .number()
          .int()
          .min(1)
          .max(SHOW_STATUSES.length - 1)
          .optional(),
        o: str(L.note).optional(),
        tr: tr.optional(),
      }),
    )
    .max(L.boardShows),
  holidays: z
    .array(z.object({ from: date, to: date, title: str(L.title), tr: tr.optional() }))
    .max(L.holidays),
});
export type PlayerCulture = z.infer<typeof playerCultureSchema>;

export const cultureStatusCode = (s: ShowStatus): number => SHOW_STATUSES.indexOf(s);

/** The `CultureTimetable` of the pure functions; ids of shows, events and halls are their indexes as text. */
export function cultureTimetableOf(c: PlayerCulture): CultureTimetable {
  return {
    shows: c.shows.map((s, i) => ({
      id: String(i),
      eventId: String(s.n),
      venueId: String(s.v),
      date: s.d,
      start: s.f,
      end: s.e,
      price: s.p ?? '',
      status: SHOW_STATUSES[s.s ?? 0] ?? 'scheduled',
      note: s.o ?? '',
      ...(s.tr ? { tr: s.tr } : {}),
    })),
    holidays: c.holidays.map((h) => ({
      dateFrom: h.from,
      dateTo: h.to,
      title: h.title,
      ...(h.tr ? { tr: h.tr } : {}),
    })),
  };
}
