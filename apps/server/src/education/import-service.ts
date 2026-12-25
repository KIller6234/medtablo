// The import of the lessons (ADR 0051, ADR 0004): the browser sends the parsed matrix; the server checks every
// row against the lesson schema of the core, maps the group names and writes everything in ONE
// serializable transaction or nothing (a bad row is reported by number and nothing is written).
import {
  EDU_LIMITS,
  lessonsOverlap,
  parseLessonMatrix,
  type EduMode,
  type FieldDefinition,
  type LessonImportRow,
  type LessonIssue,
} from '@medtablo/shared';
import type { tenantDb } from '../auth/index.js';
import type { Prisma } from '../generated/prisma/client.js';
import { customFieldsOf as sectorCustomFields } from '../sectors/custom-fields.js';
import { AppError } from '../http-errors.js';
import { inBranch, type ActiveBranch } from '../switcher/active-branch.js';

type Db = Pick<ReturnType<typeof tenantDb>, 'eduGroup' | 'eduLesson' | 'customField' | 'branch'>;
export type ImportMode = 'replace' | 'add';

export interface ImportIssue extends Omit<LessonIssue, 'code'> {
  code: string;
}
export interface ImportReport {
  ok: boolean;
  rows: number;
  lessons: number;
  newGroups: string[];
  groups: number;
  removed: number;
  duplicates: number;
  errors: ImportIssue[];
  truncated: boolean;
}

/** Kept for the education callers: the own fields of the product `education`. */
export const customFieldsOf = (
  db: Pick<Db, 'customField'>,
  productCode = 'education',
): Promise<FieldDefinition[]> => sectorCustomFields(db, productCode);

const slot = (l: LessonImportRow, groupId: string) =>
  [
    groupId,
    l.weekday,
    l.lessonNumber,
    l.span,
    l.week,
    l.subject,
    l.teacher,
    l.room,
    JSON.stringify(l.extra),
  ].join('\u0000');

/** Plans (and with `write` performs) an import inside the caller's transaction. */
export async function runImport(
  tx: Db,
  matrix: readonly (readonly unknown[])[],
  mode: ImportMode,
  active: ActiveBranch,
  write: boolean,
  opts: {
    /** The kind of institution: a university file has the span and the corpus columns. */
    kind?: EduMode;
    /** What the preview said a replace removes; required to write a replace (409 `import_changed`). */
    expectedRemoved?: number | undefined;
  } = {},
): Promise<ImportReport> {
  const kind = opts.kind ?? 'school';
  const custom = await customFieldsOf(tx);
  const parsed = parseLessonMatrix(custom, matrix, kind);
  const report: ImportReport = {
    ok: false,
    rows: parsed.rowCount,
    lessons: 0,
    newGroups: [],
    groups: 0,
    removed: 0,
    duplicates: 0,
    errors: [...parsed.errors],
    truncated: parsed.truncated,
  };
  if (report.errors.length > 0) return report;
  if (parsed.lessons.length === 0) {
    report.errors.push({ row: 0, key: null, code: 'empty_file' });
    return report;
  }
  // The corpus of a row is the branch the cabinet writes to now: empty or its name; another corpus is another branch.
  if (kind === 'higher') {
    const name = active.id
      ? ((await tx.branch.findFirst({ where: { id: active.id }, select: { name: true } }))?.name ??
        '')
      : '';
    const same = (c: string) => c.trim().toLowerCase() === name.trim().toLowerCase();
    for (const l of parsed.lessons) {
      if (l.corpus.trim() !== '' && !same(l.corpus) && report.errors.length < 100) {
        report.errors.push({ row: l.row, key: 'corpus', code: 'corpus_other_branch' });
      }
    }
    if (report.errors.length > 0) return report;
  }

  // Groups of the whole organization are looked at: a name is unique in it (ADR 0051).
  const existing = await tx.eduGroup.findMany({
    select: { id: true, name: true, branchId: true },
    take: EDU_LIMITS.groups + 1,
  });
  const byName = new Map(existing.map((g) => [g.name.toLowerCase(), g]));
  const wanted = new Map<string, string>();
  for (const l of parsed.lessons) {
    const key = l.group.toLowerCase();
    const g = byName.get(key);
    if (g && !inBranch(active, g.branchId)) {
      if (report.errors.length < 100) {
        report.errors.push({ row: l.row, key: 'group', code: 'group_other_branch' });
      }
    }
    if (!wanted.has(key)) wanted.set(key, l.group);
  }
  if (report.errors.length > 0) return report;
  const created = [...wanted.entries()].filter(([k]) => !byName.has(k));
  if (existing.length + created.length > EDU_LIMITS.groups) {
    throw new AppError(409, 'group_limit', 'Забагато груп: перевищено ліміт закладу');
  }

  const seen = new Set<string>();
  const unique: LessonImportRow[] = [];
  const groupKey = (l: LessonImportRow) => l.group.toLowerCase();
  for (const l of parsed.lessons) {
    const k = slot(l, groupKey(l));
    if (seen.has(k)) report.duplicates++;
    else {
      seen.add(k);
      unique.push(l);
    }
  }
  report.newGroups = created.map(([, name]) => name);
  report.groups = wanted.size;
  report.lessons = unique.length;

  const groupIds = [...wanted.keys()]
    .map((k) => byName.get(k)?.id)
    .filter((id): id is string => id !== undefined);
  const stale =
    mode === 'replace' && groupIds.length > 0
      ? await tx.eduLesson.count({ where: { groupId: { in: groupIds } } })
      : 0;
  const total = await tx.eduLesson.count();
  if (total - stale + unique.length > EDU_LIMITS.lessons) {
    throw new AppError(409, 'lesson_limit', 'Забагато уроків: перевищено ліміт закладу');
  }
  // A pair of the file may not cut into a lesson that stays (an `add`, or a group the file does not name).
  if (mode === 'add' && groupIds.length > 0) {
    const kept = await tx.eduLesson.findMany({
      where: { groupId: { in: groupIds } },
      select: { groupId: true, weekday: true, lessonNumber: true, span: true, week: true },
      take: EDU_LIMITS.lessons,
    });
    const byGroup = new Map<string, typeof kept>();
    for (const o of kept) byGroup.set(o.groupId, [...(byGroup.get(o.groupId) ?? []), o]);
    for (const l of unique) {
      const id = byName.get(groupKey(l))?.id;
      const others = id ? (byGroup.get(id) ?? []) : [];
      const me = { ...l, week: l.week };
      if (
        others.some((o) => lessonsOverlap(me, { ...o, week: o.week as 'all' | 'odd' | 'even' })) &&
        report.errors.length < 100
      ) {
        report.errors.push({ row: l.row, key: 'lesson', code: 'lesson_overlap' });
      }
    }
    if (report.errors.length > 0) {
      report.ok = false;
      return report;
    }
  }
  report.removed = stale;
  report.ok = true;
  if (!write) return report;
  // A replace removes rows: it is written only against the number the cabinet showed (required).
  if (mode === 'replace' && opts.expectedRemoved !== report.removed) {
    throw new AppError(
      409,
      'import_changed',
      'Розклад змінився після перевірки файлу: перевірте файл ще раз',
    );
  }

  const base = (await tx.eduGroup.aggregate({ _max: { sortOrder: true } }))._max.sortOrder ?? -1;
  const ids = new Map(existing.map((g) => [g.name.toLowerCase(), g.id]));
  let order = base;
  for (const [key, name] of created) {
    const g = await tx.eduGroup.create({
      // The tenant client sets organizationId again from the session.
      data: { organizationId: '', branchId: active.id, name, sortOrder: ++order },
      select: { id: true },
    });
    ids.set(key, g.id);
  }
  if (stale > 0) await tx.eduLesson.deleteMany({ where: { groupId: { in: groupIds } } });
  const data: Prisma.EduLessonCreateManyInput[] = unique.map((l) => ({
    organizationId: '',
    branchId: active.id,
    groupId: ids.get(groupKey(l))!,
    weekday: l.weekday,
    lessonNumber: l.lessonNumber,
    span: l.span,
    subject: l.subject,
    teacher: l.teacher,
    room: l.room,
    week: l.week,
    extra: l.extra as Prisma.InputJsonValue,
  }));
  for (let i = 0; i < data.length; i += 1000) {
    await tx.eduLesson.createMany({ data: data.slice(i, i + 1000) });
  }
  return report;
}
