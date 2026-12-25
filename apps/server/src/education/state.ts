// The `edu` block of the player state (ADR 0051). Built for a screen with `template = education` only; the
// board computes "now" from the lessons itself, so the body only depends on the data (and on the day
// window of the substitutions and the holidays, which the 10 minute cache lifetime keeps fresh).
import {
  addDays,
  EDU_LIMITS,
  type EduMode,
  kyivMoment,
  weekCode,
  type PlayerEdu,
  type WeekKind,
} from '@medtablo/shared';
import type { PrismaClient } from '../db.js';
import { resolveSectorPlacement } from '../sectors/placement.js';
import { FIRST_BRANCH_ORDER } from '../switcher/active-branch.js';
import { trOf, type Tr } from '../sectors/translations.js';
import { forOrganization, NOOP_HOOKS } from '../tenant.js';

export interface EduScope {
  organizationId: string;
  branchId: string | null;
  eduGroupId: string | null;
  /** A university board of every corpus the access covers (ADR 0056); only in the `higher` mode and without a group. */
  eduAllBranches?: boolean;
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
  const settings = await scoped.eduSettings.findFirst({
    orderBy: { createdAt: 'asc' },
    select: { swapParity: true, mode: true },
  });
  const mode: EduMode = settings?.mode === 'higher' ? 'higher' : 'school';
  const allCorps = mode === 'higher' && scope.eduAllBranches === true && !scope.eduGroupId;
  // Placement (ADR 0030, 0051): a group screen follows the branch of its group, any other screen its own branch;
  // an all-corpuses screen takes every branch the access covers (ADR 0056).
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
    allCorps,
  );
  if (!placed) return undefined;
  const { inBranch, own: ownGroup } = placed;
  // The corpuses (branches) of a university board, oldest first; an unassigned row belongs to the first one.
  let corps: { id: string; name: string }[] = [];
  if (mode === 'higher') {
    const all = await scoped.branch.findMany({
      orderBy: FIRST_BRANCH_ORDER,
      take: EDU_LIMITS.corps,
      select: { id: true, name: true },
    });
    if (allCorps) {
      corps = placed.covered.length ? all.filter((b) => placed.covered.includes(b.id)) : all;
      if (all.length > 0 && corps.length === 0) return undefined;
    } else {
      const wanted = scope.eduGroupId ? (ownGroup?.branchId ?? placed.firstId) : placed.branchId;
      corps = all.filter((b) => b.id === wanted);
    }
  }
  const corpOf = (branchId: string | null) => {
    const i = corps.findIndex((c) => c.id === (branchId ?? placed.firstId));
    return i < 0 ? 0 : i;
  };
  const today = kyivMoment(nowMs).date;
  const groupSelect = { id: true, name: true, branchId: true, translations: true } as const;
  const groupOrder = [{ sortOrder: 'asc' as const }, { id: 'asc' as const }];
  // One row over the limit only proves that the list was cut. An all-corpuses board gives every corpus its share,
  // so the last corpuses are never the ones that vanish silently.
  let groupsCut = false;
  const loadGroups = async () => {
    if (scope.eduGroupId) {
      return ownGroup
        ? scoped.eduGroup.findMany({ where: { id: scope.eduGroupId }, select: groupSelect })
        : [];
    }
    if (!allCorps || corps.length < 2) {
      const rows = await scoped.eduGroup.findMany({
        where: inBranch,
        orderBy: groupOrder,
        take: EDU_LIMITS.groups + 1,
        select: groupSelect,
      });
      groupsCut = rows.length > EDU_LIMITS.groups;
      return rows.slice(0, EDU_LIMITS.groups);
    }
    const share = Math.max(1, Math.floor(EDU_LIMITS.groups / corps.length));
    const perCorp = await Promise.all(
      corps.map((c) =>
        scoped.eduGroup.findMany({
          where:
            c.id === placed.firstId
              ? { OR: [{ branchId: c.id }, { branchId: null }] }
              : { branchId: c.id },
          orderBy: groupOrder,
          take: share + 1,
          select: groupSelect,
        }),
      ),
    );
    groupsCut = perCorp.some((rows) => rows.length > share);
    return perCorp.flatMap((rows) => rows.slice(0, share));
  };
  const [groupRows, bells, holidays] = await Promise.all([
    loadGroups(),
    scoped.eduBell.findMany({
      where: inBranch,
      orderBy: [{ number: 'asc' }, { id: 'asc' }],
      take: allCorps ? EDU_LIMITS.bells * EDU_LIMITS.corps : EDU_LIMITS.bells,
      select: { number: true, startTime: true, endTime: true, branchId: true },
    }),
    scoped.eduHoliday.findMany({
      where: {
        ...inBranch,
        dateTo: { gte: new Date(`${addDays(today, -EDU_LIMITS.subsBackDays)}T00:00:00Z`) },
      },
      orderBy: [{ dateFrom: 'asc' }, { id: 'asc' }],
      take: EDU_LIMITS.holidays,
      select: { dateFrom: true, dateTo: true, title: true, translations: true, branchId: true },
    }),
  ]);
  // Groups of an all-corpuses board come corpus by corpus, in their own order inside each one.
  const groups = allCorps
    ? groupRows
        .map((g, i) => ({ g, i, c: corpOf(g.branchId) }))
        .sort((a, b) => a.c - b.c || a.i - b.i)
        .map((x) => x.g)
    : groupRows;
  const index = new Map(groups.map((g, i) => [g.id, i]));
  const ids = [...index.keys()];
  const lessonSelect = {
    groupId: true,
    weekday: true,
    lessonNumber: true,
    span: true,
    subject: true,
    teacher: true,
    room: true,
    week: true,
    translations: true,
  } as const;
  type LessonRow = Awaited<
    ReturnType<typeof scoped.eduLesson.findMany<{ select: typeof lessonSelect }>>
  >[number];
  const lessonRows: LessonRow[] = [];
  const lessonOrder = [
    { weekday: 'asc' as const },
    { lessonNumber: 'asc' as const },
    { id: 'asc' as const },
  ];
  // One row over the limit only proves that the list was cut (the board says so). A cut list is then read again
  // weekday by weekday with an equal share, so a late day does not vanish while an early one is whole.
  const loadLessons = async (): Promise<{ rows: typeof lessonRows; cut: boolean }> => {
    const first = await scoped.eduLesson.findMany({
      where: { groupId: { in: ids } },
      orderBy: lessonOrder,
      take: EDU_LIMITS.lessons + 1,
      select: lessonSelect,
    });
    if (first.length <= EDU_LIMITS.lessons) return { rows: first, cut: false };
    const share = Math.ceil(EDU_LIMITS.lessons / 7);
    const days = await Promise.all(
      [1, 2, 3, 4, 5, 6, 7].map((weekday) =>
        scoped.eduLesson.findMany({
          where: { groupId: { in: ids }, weekday },
          orderBy: lessonOrder,
          take: share,
          select: lessonSelect,
        }),
      ),
    );
    return { rows: days.flat().slice(0, EDU_LIMITS.lessons), cut: true };
  };
  const [loaded, subs] = ids.length
    ? await Promise.all([
        loadLessons(),
        scoped.eduSubstitution.findMany({
          where: {
            groupId: { in: ids },
            date: {
              gte: new Date(`${addDays(today, -EDU_LIMITS.subsBackDays)}T00:00:00Z`),
              lte: new Date(`${addDays(today, EDU_LIMITS.subsAheadDays)}T00:00:00Z`),
            },
          },
          orderBy: [{ date: 'asc' }, { lessonNumber: 'asc' }, { id: 'asc' }],
          take: EDU_LIMITS.substitutions + 1,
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
    : [{ rows: lessonRows, cut: false }, []];
  const lessons = loaded.rows;
  const cut = groupsCut || loaded.cut || subs.length > EDU_LIMITS.substitutions;
  const withTr = <T extends object>(o: T, tr: Tr | undefined) => (tr ? { ...o, tr } : o);
  const nonEmpty = (k: string, v: string) => (v === '' ? {} : { [k]: v });
  const hm = (rows: typeof bells) =>
    rows.map((b) => ({ n: b.number, from: b.startTime, to: b.endTime }));
  return {
    own: scope.eduGroupId ? 0 : null,
    ...(mode === 'higher' ? { mode: 'higher' as const } : {}),
    ...(allCorps ? { all: true as const } : {}),
    ...(corps.length > 0
      ? {
          corps: corps.map((c) =>
            allCorps
              ? {
                  name: c.name,
                  b: hm(bells.filter((b) => corpOf(b.branchId) === corps.indexOf(c))),
                }
              : { name: c.name },
          ),
        }
      : {}),
    groups: groups.map((g) =>
      withTr(
        { name: g.name, ...(corps.length > 0 ? { c: corpOf(g.branchId) } : {}) },
        trOf(g.translations, langs, ['name']),
      ),
    ),
    bells: allCorps ? [] : hm(bells),
    lessons: lessons.slice(0, EDU_LIMITS.lessons).map((l) =>
      withTr(
        {
          g: index.get(l.groupId)!,
          d: l.weekday,
          n: l.lessonNumber,
          ...(l.span > 1 ? { k: l.span } : {}),
          s: l.subject,
          ...nonEmpty('t', l.teacher),
          ...nonEmpty('r', l.room),
          ...(l.week === 'all' ? {} : { w: weekCode(l.week as WeekKind) }),
        },
        trOf(l.translations, langs, ['subject', 'teacher']),
      ),
    ),
    subs: subs.slice(0, EDU_LIMITS.substitutions).map((s) =>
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
        {
          from: day(h.dateFrom),
          to: day(h.dateTo),
          title: h.title,
          ...(allCorps ? { c: corpOf(h.branchId) } : {}),
        },
        trOf(h.translations, langs, ['title']),
      ),
    ),
    ...(settings?.swapParity ? { swap: true as const } : {}),
    ...(cut ? { cut: true as const } : {}),
  };
}
