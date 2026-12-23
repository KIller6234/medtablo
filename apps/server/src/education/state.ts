// The `edu` block of the player state (ADR 0051). Built for a screen with `template = education` only; the
// board computes "now" from the lessons itself, so the body only depends on the data (and on the day
// window of the substitutions and the holidays, which the 10 minute cache lifetime keeps fresh).
import {
  addDays,
  EDU_LIMITS,
  kyivMoment,
  weekCode,
  type PlayerEdu,
  type WeekKind,
} from '@medtablo/shared';
import type { PrismaClient } from '../db.js';
import { resolveSectorPlacement } from '../sectors/placement.js';
import { trOf, type Tr } from '../sectors/translations.js';
import { forOrganization, NOOP_HOOKS } from '../tenant.js';

export interface EduScope {
  organizationId: string;
  branchId: string | null;
  eduGroupId: string | null;
}

export { trOf };

const day = (d: Date) => d.toISOString().slice(0, 10);

export async function buildEduBlock(
  db: PrismaClient,
  scope: EduScope,
  langs: readonly string[],
  nowMs: number,
): Promise<PlayerEdu | undefined> {
  const scoped = forOrganization(db, scope.organizationId, NOOP_HOOKS);
  // Placement (ADR 0030, 0051): a group screen follows the branch of its group, any other screen its own branch.
  const placed = await resolveSectorPlacement(
    scoped,
    'education',
    nowMs,
    scope.branchId,
    scope.eduGroupId
      ? () =>
          scoped.eduGroup.findFirst({
            where: { id: scope.eduGroupId! },
            select: { id: true, branchId: true },
          })
      : null,
  );
  if (!placed) return undefined;
  const { inBranch, own: ownGroup } = placed;
  const today = kyivMoment(nowMs).date;
  const [groups, bells, settings, holidays] = await Promise.all([
    scope.eduGroupId && !ownGroup
      ? Promise.resolve([])
      : scoped.eduGroup.findMany({
          where: scope.eduGroupId ? { id: scope.eduGroupId } : inBranch,
          orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
          take: EDU_LIMITS.groups,
          select: { id: true, name: true, translations: true },
        }),
    scoped.eduBell.findMany({
      where: inBranch,
      orderBy: { number: 'asc' },
      take: EDU_LIMITS.bells,
      select: { number: true, startTime: true, endTime: true },
    }),
    scoped.eduSettings.findFirst({ select: { swapParity: true } }),
    scoped.eduHoliday.findMany({
      where: {
        ...inBranch,
        dateTo: { gte: new Date(`${addDays(today, -EDU_LIMITS.subsBackDays)}T00:00:00Z`) },
      },
      orderBy: { dateFrom: 'asc' },
      take: EDU_LIMITS.holidays,
      select: { dateFrom: true, dateTo: true, title: true, translations: true },
    }),
  ]);
  const index = new Map(groups.map((g, i) => [g.id, i]));
  const ids = [...index.keys()];
  const [lessons, subs] = ids.length
    ? await Promise.all([
        scoped.eduLesson.findMany({
          where: { groupId: { in: ids } },
          orderBy: [{ weekday: 'asc' }, { lessonNumber: 'asc' }, { id: 'asc' }],
          take: EDU_LIMITS.lessons,
          select: {
            groupId: true,
            weekday: true,
            lessonNumber: true,
            subject: true,
            teacher: true,
            room: true,
            week: true,
            translations: true,
          },
        }),
        scoped.eduSubstitution.findMany({
          where: {
            groupId: { in: ids },
            date: {
              gte: new Date(`${addDays(today, -EDU_LIMITS.subsBackDays)}T00:00:00Z`),
              lte: new Date(`${addDays(today, EDU_LIMITS.subsAheadDays)}T00:00:00Z`),
            },
          },
          orderBy: [{ date: 'asc' }, { lessonNumber: 'asc' }],
          take: EDU_LIMITS.substitutions,
          select: {
            groupId: true,
            date: true,
            lessonNumber: true,
            cancelled: true,
            subject: true,
            teacher: true,
            room: true,
            note: true,
            translations: true,
          },
        }),
      ])
    : [[], []];
  const withTr = <T extends object>(o: T, tr: Tr | undefined) => (tr ? { ...o, tr } : o);
  const nonEmpty = (k: string, v: string) => (v === '' ? {} : { [k]: v });
  return {
    own: scope.eduGroupId ? 0 : null,
    groups: groups.map((g) => withTr({ name: g.name }, trOf(g.translations, langs, ['name']))),
    bells: bells.map((b) => ({ n: b.number, from: b.startTime, to: b.endTime })),
    lessons: lessons.map((l) =>
      withTr(
        {
          g: index.get(l.groupId)!,
          d: l.weekday,
          n: l.lessonNumber,
          s: l.subject,
          ...nonEmpty('t', l.teacher),
          ...nonEmpty('r', l.room),
          ...(l.week === 'all' ? {} : { w: weekCode(l.week as WeekKind) }),
        },
        trOf(l.translations, langs, ['subject', 'teacher']),
      ),
    ),
    subs: subs.map((s) =>
      withTr(
        {
          g: index.get(s.groupId)!,
          date: day(s.date),
          n: s.lessonNumber,
          ...(s.cancelled ? { x: true as const } : {}),
          ...nonEmpty('s', s.subject),
          ...nonEmpty('t', s.teacher),
          ...nonEmpty('r', s.room),
          ...nonEmpty('o', s.note),
        },
        trOf(s.translations, langs, ['subject', 'teacher', 'note']),
      ),
    ),
    holidays: holidays.map((h) =>
      withTr(
        { from: day(h.dateFrom), to: day(h.dateTo), title: h.title },
        trOf(h.translations, langs, ['title']),
      ),
    ),
    ...(settings?.swapParity ? { swap: true as const } : {}),
  };
}
