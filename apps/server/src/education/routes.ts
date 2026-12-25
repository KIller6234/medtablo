// Cabinet API of the product `education` (ADR 0051): groups, bells, lessons, substitutions, holidays,
// settings and the Excel import. Administrator and editor write, every role reads; every call checks the
// access of the product once (`assertEduAccess`) and works inside the active branch of the account.
import {
  EDU_LESSON_SCHEMA,
  EDU_LESSON_SCHEMA_HIGHER,
  EDU_LIMITS,
  EDU_PRODUCT,
  eduBellsInput,
  eduGroupInput,
  eduGroupPatch,
  eduHolidayInput,
  eduLessonInput,
  eduLessonPatch,
  eduListQuery,
  eduSettingsInput,
  eduSubstitutionInput,
  FIELD_LIMITS,
  lessonsOverlap,
  spanFits,
  validateRecord,
  type EduMode,
  type FieldDefinition,
  isAdminRole,
} from '@medtablo/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { guard, tenantDb } from '../auth/index.js';
import type { PrismaClient } from '../db.js';
import type { Prisma } from '../generated/prisma/client.js';
import { AppError, validate } from '../http-errors.js';
import type { Entitlements } from '../platform/entitlements/index.js';
import {
  branchWhere,
  resolveActiveBranch,
  userBranchLimit,
  type ActiveBranch,
} from '../switcher/active-branch.js';
import { isForeignKeyViolation, isTransactionConflict, withConflictRetry } from '../tx-errors.js';
import { createLimiter, type ImportRateLimit } from '../user-limiter.js';
import { assertEduAccess, type EduNeed } from './access.js';
import { customFieldsOf, runImport, type ImportMode } from './import-service.js';

const idParam = z.strictObject({ id: z.string().min(1).max(64) });
const importBody = z.strictObject({
  matrix: z
    .array(
      z
        .array(z.union([z.string().max(5000), z.number(), z.boolean(), z.null()]))
        .max(FIELD_LIMITS.fields * 2),
    )
    .max(EDU_LIMITS.importRows + 30),
  mode: z.enum(['replace', 'add']).default('replace'),
  /** What the preview said a replace removes: the write refuses a file whose effect changed since (409). */
  expectedRemoved: z.number().int().min(0).max(EDU_LIMITS.lessons).optional(),
});
const SMALL = 16 * 1024;
const IMPORT_BODY = 2 * 1024 * 1024;

const dateOf = (s: string) => new Date(`${s}T00:00:00Z`);
const dayText = (d: Date) => d.toISOString().slice(0, 10);
const gone = (what: string) => new AppError(404, 'not_found', `${what} не знайдено`);
// A missing group is a 404 in every route of the product, as on the screens (ADR 0056).
const groupGone = () => new AppError(404, 'group_not_found', 'Групу не знайдено');
const overlap = () =>
  new AppError(409, 'lesson_overlap', 'Пара накладається на інше заняття цієї групи в цей день');
const stale = (e: unknown): never => {
  if (isTransactionConflict(e)) {
    throw new AppError(409, 'conflict', 'Дані змінилися, повторіть дію');
  }
  if (isForeignKeyViolation(e)) throw groupGone();
  throw e;
};

export interface EducationDeps {
  db: PrismaClient;
  entitlements: Entitlements;
  importRateLimit?: ImportRateLimit;
}

export function registerEducationRoutes(app: FastifyInstance, deps: EducationDeps): void {
  const { db, entitlements } = deps;
  const limit = createLimiter(deps.importRateLimit ?? { max: 10, windowMs: 60_000 });
  const read = { onRequest: guard(), bodyLimit: SMALL };
  const write = { onRequest: guard('admin', 'editor'), bodyLimit: SMALL };

  /** Access and branch of a request: the one place that answers "may this account do `need` here". */
  async function begin(req: FastifyRequest, need: EduNeed) {
    const scoped = tenantDb(req, db);
    const active = await resolveActiveBranch(req, scoped);
    await assertEduAccess(entitlements, req, need, active.id);
    return { scoped, active, inActive: branchWhere(active) };
  }

  /** The branches of the whole clinic belong to every corpus: a tariff of some branches or a limited account may not change them. */
  async function assertWholeClinic(req: FastifyRequest, scoped: ReturnType<typeof tenantDb>) {
    const limited = userBranchLimit(req) !== null;
    let tariff = false;
    if (!limited) {
      const covered = await entitlements.branchIds(req.auth!.user.organizationId, EDU_PRODUCT);
      if (covered.length > 0) {
        const all = await scoped.branch.findMany({ select: { id: true } });
        tariff = all.some((b) => !covered.includes(b.id));
      }
    }
    if (limited || tariff) {
      throw new AppError(
        403,
        'branch_forbidden',
        'Параметри розкладу спільні для всього закладу: їх змінює користувач без обмеження філіями і тарифом на частину філій',
      );
    }
  }

  const modeOf = async (
    scoped: Pick<ReturnType<typeof tenantDb>, 'eduSettings'>,
  ): Promise<EduMode> =>
    (await scoped.eduSettings.findFirst({ orderBy: { createdAt: 'asc' }, select: { mode: true } }))
      ?.mode === 'higher'
      ? 'higher'
      : 'school';

  /** Lessons of the group on that day that the pair would cut into (the same bells are subgroups). */
  const assertNoOverlap = async (
    tx: Pick<ReturnType<typeof tenantDb>, 'eduLesson'>,
    placed: { groupId: string; weekday: number; lessonNumber: number; span: number; week: string },
    exceptId?: string,
  ) => {
    if (!spanFits(placed.lessonNumber, placed.span)) {
      throw new AppError(400, 'validation_error', 'Пара виходить за останній дзвінок', [
        { in: 'body', path: 'span', message: 'span_range' },
      ]);
    }
    const others = await tx.eduLesson.findMany({
      where: {
        groupId: placed.groupId,
        weekday: placed.weekday,
        ...(exceptId ? { NOT: { id: exceptId } } : {}),
      },
      select: { lessonNumber: true, span: true, week: true, weekday: true },
    });
    const me = { ...placed, week: placed.week as 'all' | 'odd' | 'even' };
    if (others.some((o) => lessonsOverlap(me, { ...o, week: o.week as 'all' | 'odd' | 'even' }))) {
      throw overlap();
    }
  };

  const ownGroup = async (
    tx: Pick<ReturnType<typeof tenantDb>, 'eduGroup'>,
    id: string,
    active: ActiveBranch,
  ) => {
    const g = await tx.eduGroup.findFirst({
      where: { id, ...branchWhere(active) },
      select: { id: true, branchId: true },
    });
    if (!g) throw groupGone();
    return g;
  };

  /** Own fields are checked by the same validator as the Excel rows; an unknown key is an error. */
  const checkExtra = (custom: FieldDefinition[], extra: Record<string, unknown> | undefined) => {
    if (!extra || Object.keys(extra).length === 0) return {};
    const r = validateRecord({ v: 1, fields: custom }, extra);
    if (!r.ok) {
      throw new AppError(
        400,
        'validation_error',
        'Некоректні власні поля',
        r.errors.map((e) => ({ in: 'body', path: `extra.${e.key}`, message: e.code })),
      );
    }
    return r.values;
  };

  // ---- Overview -------------------------------------------------------------------------------
  app.get('/api/education/overview', read, async (req, reply) => {
    const { scoped, active, inActive } = await begin(req, 'read');
    const [groups, bells, settings, custom, branch, multiBellLessons] = await Promise.all([
      scoped.eduGroup.findMany({
        where: inActive,
        orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        take: EDU_LIMITS.groups,
        select: { id: true, name: true, sortOrder: true, translations: true },
      }),
      scoped.eduBell.findMany({
        where: inActive,
        orderBy: { number: 'asc' },
        take: EDU_LIMITS.bells,
        select: { number: true, startTime: true, endTime: true },
      }),
      scoped.eduSettings.findFirst({
        orderBy: { createdAt: 'asc' },
        select: { swapParity: true, mode: true },
      }),
      customFieldsOf(scoped),
      active.id
        ? scoped.branch.findFirst({ where: { id: active.id }, select: { name: true } })
        : null,
      // The question of a switch back to a school names how many pairs take several bells.
      scoped.eduLesson.count({ where: { span: { gt: 1 } } }),
    ]);
    const mode: EduMode = settings?.mode === 'higher' ? 'higher' : 'school';
    reply.header('cache-control', 'no-store');
    return {
      branchId: active.id,
      /** The corpus the cabinet writes to now (the name an import and an export use). */
      corpusName: branch?.name ?? '',
      groups,
      bells,
      settings: { swapParity: settings?.swapParity ?? false, mode },
      schema: mode === 'higher' ? EDU_LESSON_SCHEMA_HIGHER : EDU_LESSON_SCHEMA,
      customFields: custom,
      multiBellLessons,
      limits: EDU_LIMITS,
    };
  });

  // ---- Groups ---------------------------------------------------------------------------------
  app.post('/api/education/groups', write, async (req, reply) => {
    const body = validate(req).body(eduGroupInput);
    const { scoped, active } = await begin(req, 'write');
    const group = await withConflictRetry(() =>
      scoped.$transaction(
        async (tx) => {
          if ((await tx.eduGroup.count()) >= EDU_LIMITS.groups) {
            throw new AppError(409, 'group_limit', 'Забагато груп: перевищено ліміт закладу');
          }
          // The import matches names without regard to case, so a name that differs only in case is the same group.
          if (
            await tx.eduGroup.findFirst({
              where: { name: { equals: body.name, mode: 'insensitive' } },
              select: { id: true },
            })
          ) {
            throw new AppError(409, 'group_exists', 'Група з такою назвою вже є');
          }
          const max = await tx.eduGroup.aggregate({ _max: { sortOrder: true } });
          return tx.eduGroup.create({
            data: {
              organizationId: '',
              branchId: active.id,
              name: body.name,
              translations: (body.translations ?? {}) as Prisma.InputJsonValue,
              sortOrder: (max._max.sortOrder ?? -1) + 1,
            },
            select: { id: true, name: true, sortOrder: true, translations: true },
          });
        },
        { isolationLevel: 'Serializable' },
      ),
    ).catch(stale);
    req.audit = { entity: 'edu-group', entityId: group.id };
    return reply.status(201).send(group);
  });

  app.patch('/api/education/groups/:id', write, async (req) => {
    const { id } = validate(req).params(idParam);
    const body = validate(req).body(eduGroupPatch);
    const { scoped, active } = await begin(req, 'write');
    const group = await withConflictRetry(() =>
      scoped.$transaction(
        async (tx) => {
          await ownGroup(tx, id, active);
          if (body.name !== undefined) {
            const same = await tx.eduGroup.findFirst({
              where: { name: { equals: body.name, mode: 'insensitive' }, NOT: { id } },
              select: { id: true },
            });
            if (same) throw new AppError(409, 'group_exists', 'Група з такою назвою вже є');
          }
          const data: Prisma.EduGroupUncheckedUpdateManyInput = {
            ...(body.name !== undefined ? { name: body.name } : {}),
            ...(body.translations !== undefined
              ? { translations: body.translations as Prisma.InputJsonValue }
              : {}),
          };
          await tx.eduGroup.updateMany({ where: { id }, data });
          return tx.eduGroup.findFirstOrThrow({
            where: { id },
            select: { id: true, name: true, sortOrder: true, translations: true },
          });
        },
        { isolationLevel: 'Serializable' },
      ),
    ).catch(stale);
    req.audit = {
      entity: 'edu-group',
      entityId: id,
      details: { fields: Object.keys(body).sort() },
    };
    return group;
  });

  app.delete('/api/education/groups/:id', write, async (req, reply) => {
    const { id } = validate(req).params(idParam);
    const { scoped, active } = await begin(req, 'write');
    const unbound = await scoped.$transaction(async (tx) => {
      await ownGroup(tx, id, active);
      // A screen of the group falls back to "all groups" (the foreign key is Restrict).
      const screens = await tx.screen.updateMany({
        where: { eduGroupId: id },
        data: { eduGroupId: null },
      });
      await tx.eduGroup.deleteMany({ where: { id } });
      return screens.count;
    });
    req.audit = { entity: 'edu-group', entityId: id, details: { unboundScreens: unbound } };
    return reply.status(204).send();
  });

  // ---- Bells ----------------------------------------------------------------------------------
  app.put('/api/education/bells', write, async (req) => {
    const { bells } = validate(req).body(eduBellsInput);
    const { scoped, active, inActive } = await begin(req, 'write');
    const orphanLessons = await withConflictRetry(() =>
      scoped.$transaction(
        async (tx) => {
          await tx.eduBell.deleteMany({ where: inActive });
          if (bells.length > 0) {
            await tx.eduBell.createMany({
              data: bells.map((b) => ({ ...b, organizationId: '', branchId: active.id })),
            });
          }
          // Lessons and pairs of this corpus that now stand on a bell that is not in the table (they stay, without a time).
          const have = new Set(bells.map((b) => b.number));
          const rows = await tx.eduLesson.findMany({
            where: inActive,
            select: { lessonNumber: true, span: true },
            take: EDU_LIMITS.lessons,
          });
          return rows.filter((l) =>
            Array.from({ length: l.span }, (_, i) => l.lessonNumber + i).some((n) => !have.has(n)),
          ).length;
        },
        { isolationLevel: 'Serializable' },
      ),
    ).catch(stale);
    req.audit = { entity: 'edu-bells', details: { count: bells.length, orphanLessons } };
    return { bells, orphanLessons };
  });

  // ---- Lessons --------------------------------------------------------------------------------
  const LESSON = {
    id: true,
    groupId: true,
    weekday: true,
    lessonNumber: true,
    span: true,
    subject: true,
    teacher: true,
    room: true,
    week: true,
    translations: true,
    extra: true,
    group: { select: { name: true } },
  } as const;
  const lessonOut = (l: {
    id: string;
    groupId: string;
    weekday: number;
    lessonNumber: number;
    span: number;
    subject: string;
    teacher: string;
    room: string;
    week: string;
    translations: unknown;
    extra: unknown;
    group: { name: string };
  }) => ({
    id: l.id,
    groupId: l.groupId,
    groupName: l.group.name,
    weekday: l.weekday,
    lessonNumber: l.lessonNumber,
    span: l.span,
    subject: l.subject,
    teacher: l.teacher,
    room: l.room,
    week: l.week,
    translations: l.translations,
    extra: l.extra,
  });

  app.get('/api/education/lessons', read, async (req, reply) => {
    const q = validate(req).query(eduListQuery);
    const { scoped, inActive } = await begin(req, 'read');
    const rows = await scoped.eduLesson.findMany({
      where: { ...inActive, ...(q.groupId ? { groupId: q.groupId } : {}) },
      orderBy: [
        { group: { sortOrder: 'asc' } },
        { weekday: 'asc' },
        { lessonNumber: 'asc' },
        { id: 'asc' },
      ],
      take: EDU_LIMITS.lessons + 1,
      select: LESSON,
    });
    reply.header('cache-control', 'no-store');
    // One row over the limit only proves that the list is cut: the cabinet says so, nothing is cut silently.
    const truncated = rows.length > EDU_LIMITS.lessons;
    return { items: rows.slice(0, EDU_LIMITS.lessons).map(lessonOut), truncated };
  });

  app.post('/api/education/lessons', write, async (req, reply) => {
    const body = validate(req).body(eduLessonInput);
    const { scoped, active } = await begin(req, 'write');
    const custom = await customFieldsOf(scoped);
    const extra = checkExtra(custom, body.extra);
    const row = await withConflictRetry(() =>
      scoped.$transaction(
        async (tx) => {
          const g = await ownGroup(tx, body.groupId, active);
          if ((await tx.eduLesson.count()) >= EDU_LIMITS.lessons) {
            throw new AppError(409, 'lesson_limit', 'Забагато уроків: перевищено ліміт закладу');
          }
          await assertNoOverlap(tx, body);
          return tx.eduLesson.create({
            data: {
              organizationId: '',
              branchId: g.branchId,
              groupId: body.groupId,
              weekday: body.weekday,
              lessonNumber: body.lessonNumber,
              span: body.span,
              subject: body.subject,
              teacher: body.teacher,
              room: body.room,
              week: body.week,
              translations: (body.translations ?? {}) as Prisma.InputJsonValue,
              extra: extra as Prisma.InputJsonValue,
            },
            select: LESSON,
          });
        },
        { isolationLevel: 'Serializable' },
      ),
    ).catch(stale);
    req.audit = { entity: 'edu-lesson', entityId: row.id, details: { groupId: row.groupId } };
    return reply.status(201).send(lessonOut(row));
  });

  app.patch('/api/education/lessons/:id', write, async (req) => {
    const { id } = validate(req).params(idParam);
    const body = validate(req).body(eduLessonPatch);
    const { scoped, active, inActive } = await begin(req, 'write');
    const custom = body.extra ? await customFieldsOf(scoped) : [];
    const extra = body.extra ? checkExtra(custom, body.extra) : undefined;
    const row = await withConflictRetry(() =>
      scoped.$transaction(
        async (tx) => {
          const cur = await tx.eduLesson.findFirst({
            where: { id, ...inActive },
            select: {
              id: true,
              groupId: true,
              weekday: true,
              lessonNumber: true,
              span: true,
              week: true,
            },
          });
          if (!cur) throw gone('Урок');
          const data: Prisma.EduLessonUncheckedUpdateManyInput = {};
          if (body.groupId !== undefined) {
            const g = await ownGroup(tx, body.groupId, active);
            data.groupId = body.groupId;
            data.branchId = g.branchId;
          }
          for (const k of [
            'weekday',
            'lessonNumber',
            'span',
            'subject',
            'teacher',
            'room',
            'week',
          ] as const) {
            if (body[k] !== undefined) Object.assign(data, { [k]: body[k] });
          }
          if (body.translations !== undefined)
            data.translations = body.translations as Prisma.InputJsonValue;
          if (extra !== undefined) data.extra = extra as Prisma.InputJsonValue;
          // The pair as it will be after the patch must fit the bells and not cut into another one.
          await assertNoOverlap(
            tx,
            {
              groupId: body.groupId ?? cur.groupId,
              weekday: body.weekday ?? cur.weekday,
              lessonNumber: body.lessonNumber ?? cur.lessonNumber,
              span: body.span ?? cur.span,
              week: body.week ?? cur.week,
            },
            id,
          );
          await tx.eduLesson.updateMany({ where: { id, ...inActive }, data });
          return tx.eduLesson.findFirstOrThrow({ where: { id }, select: LESSON });
        },
        { isolationLevel: 'Serializable' },
      ),
    ).catch(stale);
    req.audit = {
      entity: 'edu-lesson',
      entityId: id,
      details: { fields: Object.keys(body).sort() },
    };
    return lessonOut(row);
  });

  app.delete('/api/education/lessons/:id', write, async (req, reply) => {
    const { id } = validate(req).params(idParam);
    const { scoped, inActive } = await begin(req, 'write');
    const r = await scoped.eduLesson.deleteMany({ where: { id, ...inActive } });
    if (r.count === 0) throw gone('Урок');
    req.audit = { entity: 'edu-lesson', entityId: id };
    return reply.status(204).send();
  });

  // ---- Import ---------------------------------------------------------------------------------
  const importRoute = {
    bodyLimit: IMPORT_BODY,
    onRequest: guard('admin', 'editor'),
    preHandler: async (req: FastifyRequest) => limit(req),
  };

  app.post('/api/education/lessons/import/preview', importRoute, async (req, reply) => {
    const body = validate(req).body(importBody);
    const { scoped, active } = await begin(req, 'write');
    // A preview writes nothing: a read-only transaction would be enough, the plan is a pure read.
    const report = await runImport(scoped, body.matrix, body.mode as ImportMode, active, false, {
      kind: await modeOf(scoped),
    });
    req.audit = {
      entity: 'edu-import',
      action: 'import-preview',
      details: { rows: report.rows, errors: report.errors.length, mode: body.mode },
    };
    reply.header('cache-control', 'no-store');
    return report;
  });

  app.post('/api/education/lessons/import', importRoute, async (req, reply) => {
    const body = validate(req).body(importBody);
    const { scoped, active } = await begin(req, 'write');
    const report = await withConflictRetry(() =>
      scoped.$transaction(
        async (tx) =>
          runImport(tx, body.matrix, body.mode as ImportMode, active, true, {
            kind: await modeOf(tx),
            expectedRemoved: body.expectedRemoved,
          }),
        { isolationLevel: 'Serializable', timeout: 30_000 },
      ),
    ).catch(stale);
    req.audit = {
      entity: 'edu-import',
      action: 'import',
      details: {
        rows: report.rows,
        lessons: report.lessons,
        newGroups: report.newGroups.length,
        removed: report.removed,
        errors: report.errors.length,
        mode: body.mode,
      },
    };
    reply.header('cache-control', 'no-store');
    // A report with errors is a 422: nothing was written.
    return reply.status(report.ok ? 200 : 422).send(report);
  });

  // ---- Substitutions --------------------------------------------------------------------------
  const SUB = {
    id: true,
    groupId: true,
    date: true,
    lessonNumber: true,
    cancelled: true,
    subject: true,
    teacher: true,
    room: true,
    note: true,
    group: { select: { name: true } },
  } as const;
  const subOut = (s: {
    id: string;
    groupId: string;
    date: Date;
    lessonNumber: number;
    cancelled: boolean;
    subject: string;
    teacher: string;
    room: string;
    note: string;
    group: { name: string };
  }) => ({
    id: s.id,
    groupId: s.groupId,
    groupName: s.group.name,
    date: dayText(s.date),
    lessonNumber: s.lessonNumber,
    cancelled: s.cancelled,
    subject: s.subject,
    teacher: s.teacher,
    room: s.room,
    note: s.note,
  });

  app.get('/api/education/substitutions', read, async (req, reply) => {
    const q = validate(req).query(eduListQuery);
    const { scoped, inActive } = await begin(req, 'read');
    const rows = await scoped.eduSubstitution.findMany({
      where: {
        ...inActive,
        ...(q.groupId ? { groupId: q.groupId } : {}),
        ...(q.from ? { date: { gte: dateOf(q.from) } } : {}),
      },
      orderBy: [{ date: 'asc' }, { lessonNumber: 'asc' }, { id: 'asc' }],
      take: EDU_LIMITS.substitutions + 1,
      select: SUB,
    });
    reply.header('cache-control', 'no-store');
    const truncated = rows.length > EDU_LIMITS.substitutions;
    return { items: rows.slice(0, EDU_LIMITS.substitutions).map(subOut), truncated };
  });

  // One substitution per group, date and number: a second one replaces the first (an upsert).
  app.post('/api/education/substitutions', write, async (req, reply) => {
    const body = validate(req).body(eduSubstitutionInput);
    const { scoped, active } = await begin(req, 'write');
    const row = await withConflictRetry(() =>
      scoped.$transaction(
        async (tx) => {
          const g = await ownGroup(tx, body.groupId, active);
          // A substitution is matched by the first bell of a pair; the later bells of a pair have no lesson of their own.
          const weekday = dateOf(body.date).getUTCDay() || 7;
          const pairs = await tx.eduLesson.findMany({
            where: { groupId: body.groupId, weekday, span: { gt: 1 } },
            select: { lessonNumber: true, span: true },
          });
          if (
            pairs.some(
              (l) =>
                body.lessonNumber > l.lessonNumber && body.lessonNumber < l.lessonNumber + l.span,
            )
          ) {
            throw new AppError(
              409,
              'substitution_inside_pair',
              'Цей номер усередині пари: заміну задають на її першому дзвінку',
            );
          }
          const key = {
            groupId: body.groupId,
            date: dateOf(body.date),
            lessonNumber: body.lessonNumber,
          };
          const had = await tx.eduSubstitution.findFirst({ where: key, select: { id: true } });
          if (!had && (await tx.eduSubstitution.count()) >= EDU_LIMITS.substitutions) {
            throw new AppError(409, 'substitution_limit', 'Забагато замін: видаліть старі');
          }
          const data = {
            cancelled: body.cancelled,
            subject: body.cancelled ? '' : body.subject,
            teacher: body.cancelled ? '' : body.teacher,
            room: body.cancelled ? '' : body.room,
            note: body.note,
            translations: (body.translations ?? {}) as Prisma.InputJsonValue,
          };
          if (had) {
            await tx.eduSubstitution.updateMany({ where: { id: had.id }, data });
            return {
              created: false,
              row: await tx.eduSubstitution.findFirstOrThrow({
                where: { id: had.id },
                select: SUB,
              }),
            };
          }
          const row = await tx.eduSubstitution.create({
            data: { organizationId: '', branchId: g.branchId, ...key, ...data },
            select: SUB,
          });
          return { created: true, row };
        },
        { isolationLevel: 'Serializable' },
      ),
    ).catch(stale);
    req.audit = { entity: 'edu-substitution', entityId: row.row.id, details: { date: body.date } };
    return reply.status(row.created ? 201 : 200).send(subOut(row.row));
  });

  app.delete('/api/education/substitutions/:id', write, async (req, reply) => {
    const { id } = validate(req).params(idParam);
    const { scoped, inActive } = await begin(req, 'write');
    const r = await scoped.eduSubstitution.deleteMany({ where: { id, ...inActive } });
    if (r.count === 0) throw gone('Заміну');
    req.audit = { entity: 'edu-substitution', entityId: id };
    return reply.status(204).send();
  });

  // ---- Holidays -------------------------------------------------------------------------------
  const HOLIDAY = {
    id: true,
    dateFrom: true,
    dateTo: true,
    title: true,
    translations: true,
  } as const;
  const holidayOut = (h: {
    id: string;
    dateFrom: Date;
    dateTo: Date;
    title: string;
    translations: unknown;
  }) => ({
    id: h.id,
    dateFrom: dayText(h.dateFrom),
    dateTo: dayText(h.dateTo),
    title: h.title,
    translations: h.translations,
  });

  app.get('/api/education/holidays', read, async (req, reply) => {
    const { scoped, inActive } = await begin(req, 'read');
    const rows = await scoped.eduHoliday.findMany({
      where: inActive,
      orderBy: [{ dateFrom: 'asc' }, { id: 'asc' }],
      take: EDU_LIMITS.holidays,
      select: HOLIDAY,
    });
    reply.header('cache-control', 'no-store');
    return { items: rows.map(holidayOut) };
  });

  app.post('/api/education/holidays', write, async (req, reply) => {
    const body = validate(req).body(eduHolidayInput);
    const { scoped, active } = await begin(req, 'write');
    const row = await withConflictRetry(() =>
      scoped.$transaction(
        async (tx) => {
          if ((await tx.eduHoliday.count()) >= EDU_LIMITS.holidays) {
            throw new AppError(409, 'holiday_limit', 'Забагато вихідних: видаліть старі');
          }
          return tx.eduHoliday.create({
            data: {
              organizationId: '',
              branchId: active.id,
              dateFrom: dateOf(body.dateFrom),
              dateTo: dateOf(body.dateTo),
              title: body.title,
              translations: (body.translations ?? {}) as Prisma.InputJsonValue,
            },
            select: HOLIDAY,
          });
        },
        { isolationLevel: 'Serializable' },
      ),
    ).catch(stale);
    req.audit = { entity: 'edu-holiday', entityId: row.id };
    return reply.status(201).send(holidayOut(row));
  });

  app.delete('/api/education/holidays/:id', write, async (req, reply) => {
    const { id } = validate(req).params(idParam);
    const { scoped, inActive } = await begin(req, 'write');
    const r = await scoped.eduHoliday.deleteMany({ where: { id, ...inActive } });
    if (r.count === 0) throw gone('Вихідний');
    req.audit = { entity: 'edu-holiday', entityId: id };
    return reply.status(204).send();
  });

  // ---- Settings -------------------------------------------------------------------------------
  // The parity and the kind of institution are settings of the whole clinic (ADR 0051, 0056).
  app.put('/api/education/settings', write, async (req) => {
    const body = validate(req).body(eduSettingsInput);
    const { scoped } = await begin(req, 'write');
    await assertWholeClinic(req, scoped);
    const current = await scoped.eduSettings.findFirst({
      orderBy: { createdAt: 'asc' },
      select: { mode: true, swapParity: true },
    });
    const before: EduMode = current?.mode === 'higher' ? 'higher' : 'school';
    const changesMode = body.mode !== undefined && body.mode !== before;
    if (changesMode) {
      // The kind of institution changes the words, the form and the board of the whole clinic: administrator only, and asked twice.
      if (!isAdminRole(req.auth!.user.role)) {
        throw new AppError(403, 'forbidden', 'Тип закладу змінює лише адміністратор');
      }
      if (body.confirmMode !== true) {
        throw new AppError(400, 'confirm_required', 'Підтвердіть зміну типу закладу');
      }
    }
    const mode = body.mode ?? before;
    const swapParity = body.swapParity ?? current?.swapParity ?? false;
    await scoped.$transaction(async (tx) => {
      await tx.eduSettings.upsert({
        where: { organizationId: req.auth!.user.organizationId },
        create: { organizationId: '', swapParity, mode },
        update: { swapParity, mode },
      });
      // A school has no "all corpuses" board: the flag goes, so a later switch back does not revive it unseen.
      if (changesMode && mode === 'school') {
        await tx.screen.updateMany({
          where: { eduAllBranches: true },
          data: { eduAllBranches: false },
        });
      }
    });
    req.audit = {
      entity: 'edu-settings',
      details: { swapParity, mode, ...(changesMode ? { from: before } : {}) },
    };
    return { swapParity, mode };
  });
}
