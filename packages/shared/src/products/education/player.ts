// What a paired education screen receives in `PlayerState.edu` (ADR 0051): compact, no ids of rows, no
// organization. Groups are referred to by their index in `groups`.
import { z } from 'zod';
import { EDU_LIMITS, WEEK_KINDS, type WeekKind } from './limits.js';
import type { Timetable } from './derive.js';

const str = (max: number) => z.string().max(max * 2);
const tr = z.record(z.string().max(16), z.record(z.string().max(16), z.string().max(400)));

export const playerEduSchema = z.object({
  /** Index in `groups` of the group of this screen; null = all groups. */
  own: z.number().int().min(0).nullable(),
  groups: z
    .array(z.object({ name: str(EDU_LIMITS.groupName), tr: tr.optional() }))
    .max(EDU_LIMITS.groups),
  bells: z
    .array(
      z.object({
        n: z.number().int().min(1).max(EDU_LIMITS.bells),
        from: z.string().max(5),
        to: z.string().max(5),
      }),
    )
    .max(EDU_LIMITS.bells),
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
        tr: tr.optional(),
      }),
    )
    .max(EDU_LIMITS.holidays),
  swap: z.literal(true).optional(),
});
export type PlayerEdu = z.infer<typeof playerEduSchema>;

const WEEK_FROM_CODE: WeekKind[] = [WEEK_KINDS[0], WEEK_KINDS[1], WEEK_KINDS[2]];
export const weekCode = (w: WeekKind): number => WEEK_KINDS.indexOf(w);

/** The `Timetable` of the pure functions; the group id of every row is the index in `groups` as text. */
export function timetableOf(edu: PlayerEdu): Timetable {
  return {
    swapParity: edu.swap === true,
    bells: edu.bells.map((b) => ({ number: b.n, startTime: b.from, endTime: b.to })),
    lessons: edu.lessons.map((l) => ({
      groupId: String(l.g),
      weekday: l.d,
      lessonNumber: l.n,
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
    holidays: edu.holidays.map((h) => ({
      dateFrom: h.from,
      dateTo: h.to,
      title: h.title,
      ...(h.tr ? { tr: h.tr } : {}),
    })),
  };
}
