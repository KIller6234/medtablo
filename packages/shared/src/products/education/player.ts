// What a paired education screen receives in `PlayerState.edu` (ADR 0051): compact, no ids of rows, no
// organization. Groups are referred to by their index in `groups`.
import { z } from 'zod';
import { EDU_LIMITS, WEEK_KINDS, type WeekKind } from './limits.js';
import type { Timetable } from './derive.js';

const str = (max: number) => z.string().max(max * 2);
const tr = z.record(z.string().max(16), z.record(z.string().max(16), z.string().max(400)));
const bellSchema = z.object({
  n: z.number().int().min(1).max(EDU_LIMITS.bells),
  from: z.string().max(5),
  to: z.string().max(5),
});

export const playerEduSchema = z.object({
  /** Index in `groups` of the group of this screen; null = all groups. */
  own: z.number().int().min(0).nullable(),
  /** `higher`: the board of a university (absent = a school). */
  mode: z.literal('higher').optional(),
  /** An all-corpuses board: every corpus has its own bells in `corps[i].b`, `bells` is empty. */
  all: z.literal(true).optional(),
  /** Corpuses (branches) of a university board; a group names its corpus by index in `c`. */
  corps: z
    .array(z.object({ name: str(80), b: z.array(bellSchema).max(EDU_LIMITS.bells).optional() }))
    .max(EDU_LIMITS.corps)
    .optional(),
  groups: z
    .array(
      z.object({
        name: str(EDU_LIMITS.groupName),
        c: z
          .number()
          .int()
          .min(0)
          .max(EDU_LIMITS.corps - 1)
          .optional(),
        tr: tr.optional(),
      }),
    )
    .max(EDU_LIMITS.groups),
  bells: z.array(bellSchema).max(EDU_LIMITS.bells),
  lessons: z
    .array(
      z.object({
        g: z.number().int().min(0),
        d: z.number().int().min(1).max(7),
        n: z.number().int().min(1).max(EDU_LIMITS.bells),
        s: str(EDU_LIMITS.subject),
        t: str(EDU_LIMITS.teacher).optional(),
        r: str(EDU_LIMITS.room).optional(),
        /** 0 = every week, 1 = numerator, 2 = denominator. */
        w: z.number().int().min(0).max(2).optional(),
        /** Bells the pair takes (2..4); absent = 1. */
        k: z.number().int().min(2).max(EDU_LIMITS.maxSpan).optional(),
        tr: tr.optional(),
      }),
    )
    .max(EDU_LIMITS.lessons),
  subs: z
    .array(
      z.object({
        g: z.number().int().min(0),
        date: z.string().length(10),
        n: z.number().int().min(1).max(EDU_LIMITS.bells),
        x: z.literal(true).optional(),
        s: str(EDU_LIMITS.subject).optional(),
        t: str(EDU_LIMITS.teacher).optional(),
        r: str(EDU_LIMITS.room).optional(),
        o: str(EDU_LIMITS.note).optional(),
        tr: tr.optional(),
      }),
    )
    .max(EDU_LIMITS.substitutions),
  holidays: z
    .array(
      z.object({
        from: z.string().length(10),
        to: z.string().length(10),
        title: str(EDU_LIMITS.title),
        /** The corpus a holiday belongs to; absent = the whole board. */
        c: z
          .number()
          .int()
          .min(0)
          .max(EDU_LIMITS.corps - 1)
          .optional(),
        tr: tr.optional(),
      }),
    )
    .max(EDU_LIMITS.holidays),
  swap: z.literal(true).optional(),
  /** The lists were cut at their limits: the board says the timetable is not complete. */
  cut: z.literal(true).optional(),
});
export type PlayerEdu = z.infer<typeof playerEduSchema>;

const WEEK_FROM_CODE: WeekKind[] = [WEEK_KINDS[0], WEEK_KINDS[1], WEEK_KINDS[2]];
export const weekCode = (w: WeekKind): number => WEEK_KINDS.indexOf(w);

/**
 * The `Timetable` of the pure functions; the group id of every row is the index in `groups` as text. With `corp`
 * (an all-corpuses board) only the groups, bells and holidays of that corpus are taken.
 */
export function timetableOf(edu: PlayerEdu, corp?: number): Timetable {
  const own = corp === undefined ? undefined : edu.corps?.[corp]?.b;
  const bells = own ?? edu.bells;
  const inCorp = (g: number) => corp === undefined || (edu.groups[g]?.c ?? 0) === corp;
  return {
    swapParity: edu.swap === true,
    bells: bells.map((b) => ({ number: b.n, startTime: b.from, endTime: b.to })),
    lessons: edu.lessons
      .filter((l) => inCorp(l.g))
      .map((l) => ({
        groupId: String(l.g),
        weekday: l.d,
        lessonNumber: l.n,
        span: l.k ?? 1,
        subject: l.s,
        teacher: l.t ?? '',
        room: l.r ?? '',
        week: WEEK_FROM_CODE[l.w ?? 0] ?? 'all',
        ...(l.tr ? { tr: l.tr } : {}),
      })),
    substitutions: edu.subs.map((s) => ({
      groupId: String(s.g),
      date: s.date,
      lessonNumber: s.n,
      cancelled: s.x === true,
      subject: s.s ?? '',
      teacher: s.t ?? '',
      room: s.r ?? '',
      note: s.o ?? '',
      ...(s.tr ? { tr: s.tr } : {}),
    })),
    holidays: edu.holidays
      .filter((h) => corp === undefined || h.c === undefined || h.c === corp)
      .map((h) => ({
        dateFrom: h.from,
        dateTo: h.to,
        title: h.title,
        ...(h.tr ? { tr: h.tr } : {}),
      })),
  };
}
