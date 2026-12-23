// Cabinet API of the product `sport` (ADR 0052): venues, sections, sessions, changes of a date, holidays,
// settings and the Excel import. Administrator and editor write, every role reads; every call checks the
// access of the product once (`assertSportAccess`) and works inside the active branch of the account.
import {
  FIELD_LIMITS,
  SPORT_LIMITS,
  SPORT_SESSION_SCHEMA,
  sportChangeInput,
  sportHolidayInput,
  sportListQuery,
  sportSectionInput,
  sportSectionPatch,
  sportSessionInput,
  sportSessionPatch,
  sportSettingsInput,
  sportVenueInput,
  sportVenuePatch,
  validateRecord,
  weekdayOf,
  type FieldDefinition,
} from '@medtablo/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { guard, tenantDb } from '../auth/index.js';
import type { PrismaClient } from '../db.js';
import { customFieldsOf } from '../sectors/custom-fields.js';
import type { Prisma } from '../generated/prisma/client.js';
import { AppError, validate } from '../http-errors.js';
import type { Entitlements } from '../platform/entitlements/index.js';
import {
  branchWhere,
  resolveActiveBranch,
  userBranchLimit,
  type ActiveBranch,
} from '../switcher/active-branch.js';
import {
  isForeignKeyViolation,
  isTransactionConflict,
  isUniqueViolation,
  withConflictRetry,
} from '../tx-errors.js';
import { createLimiter, type ImportRateLimit } from '../user-limiter.js';
import type { SectorNeed } from '../sectors/access-check.js';
import { assertSportAccess } from './access.js';
import { runSportImport, type SportImportMode } from './import-service.js';

const idParam = z.strictObject({ id: z.string().min(1).max(64) });
const importBody = z.strictObject({
  matrix: z
    .array(
      z
        .array(z.union([z.string().max(5000), z.number(), z.boolean(), z.null()]))
        .max(FIELD_LIMITS.fields * 2),
    )
    .max(SPORT_LIMITS.importRows + 30),
  mode: z.enum(['replace', 'add']).default('replace'),
});
const SMALL = 16 * 1024;
const IMPORT_BODY = 2 * 1024 * 1024;
const CP = 'sport';

const dateOf = (s: string) => new Date(`${s}T00:00:00Z`);
const dayText = (d: Date) => d.toISOString().slice(0, 10);
const gone = (what: string) => new AppError(404, 'not_found', `${what} не знайдено`);
const sectionGone = () => new AppError(404, 'section_not_found', 'Секцію не знайдено');
const venueGone = () => new AppError(404, 'venue_not_found', 'Зал не знайдено');
const sessionGone = () => new AppError(404, 'session_not_found', 'Заняття не знайдено');
const ageOrder = () =>
  new AppError(400, 'validation_error', 'Вік «від» більший за «до»', [
    { in: 'body', path: 'ageMin', message: 'age_order' },
  ]);
const stale = (e: unknown): never => {
  if (isTransactionConflict(e)) {
    throw new AppError(409, 'conflict', 'Дані змінилися, повторіть дію');
  }
  if (isForeignKeyViolation(e))
    throw new AppError(409, 'conflict', 'Дані змінилися, повторіть дію');
  throw e;
};

export interface SportDeps {
  db: PrismaClient;
  entitlements: Entitlements;
  importRateLimit?: ImportRateLimit;
}

type Scoped = ReturnType<typeof tenantDb>;

export function registerSportRoutes(app: FastifyInstance, deps: SportDeps): void {
  const { db, entitlements } = deps;
  const limit = createLimiter(deps.importRateLimit ?? { max: 10, windowMs: 60_000 });
  const read = { onRequest: guard(), bodyLimit: SMALL };
  const write = { onRequest: guard('admin', 'editor'), bodyLimit: SMALL };

  /** Access and branch of a request: the one place that answers "may this account do `need` here". */
  async function begin(req: FastifyRequest, need: SectorNeed) {
    const scoped = tenantDb(req, db);
    const active = await resolveActiveBranch(req, scoped);
    await assertSportAccess(entitlements, req, need, active.id);
    return { scoped, active, inActive: branchWhere(active) };
  }

  const ownSection = async (tx: Pick<Scoped, 'sportSection'>, id: string, active: ActiveBranch) => {
    const s = await tx.sportSection.findFirst({
      where: { id, ...branchWhere(active) },
      select: { id: true, branchId: true },
    });
    if (!s) throw sectionGone();
    return s;
  };
  const ownVenue = async (tx: Pick<Scoped, 'sportVenue'>, id: string, active: ActiveBranch) => {
    const v = await tx.sportVenue.findFirst({
      where: { id, ...branchWhere(active) },
      select: { id: true, branchId: true },
    });
    if (!v) throw venueGone();
    return v;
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
  const VENUE = {
    id: true,
    name: true,
    capacity: true,
    sortOrder: true,
    translations: true,
  } as const;
  const SECTION = {
    id: true,
    name: true,
    ageMin: true,
    ageMax: true,
    level: true,
    sortOrder: true,
    translations: true,
  } as const;

  app.get('/api/sport/overview', read, async (req, reply) => {
    const { scoped, active, inActive } = await begin(req, 'read');
    const [venues, sections, settings, custom] = await Promise.all([
      scoped.sportVenue.findMany({
        where: inActive,
        orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        take: SPORT_LIMITS.venues,
        select: VENUE,
      }),
      scoped.sportSection.findMany({
        where: inActive,
        orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        take: SPORT_LIMITS.sections,
        select: SECTION,
      }),
      scoped.sportSettings.findFirst({ select: { swapParity: true } }),
      customFieldsOf(scoped, CP),
    ]);
    reply.header('cache-control', 'no-store');
    return {
      branchId: active.id,
      venues,
      sections,
      settings: { swapParity: settings?.swapParity ?? false },
      schema: SPORT_SESSION_SCHEMA,
      customFields: custom,
      limits: SPORT_LIMITS,
    };
  });

  // ---- Venues ---------------------------------------------------------------------------------
  app.post('/api/sport/venues', write, async (req, reply) => {
    const body = validate(req).body(sportVenueInput);
    const { scoped, active } = await begin(req, 'write');
    const row = await withConflictRetry(() =>
      scoped.$transaction(
        async (tx) => {
          if ((await tx.sportVenue.count()) >= SPORT_LIMITS.venues) {
            throw new AppError(409, 'venue_limit', 'Забагато залів: перевищено ліміт закладу');
          }
          if (
            await tx.sportVenue.findFirst({
              where: { name: { equals: body.name, mode: 'insensitive' } },
              select: { id: true },
            })
          ) {
            throw new AppError(409, 'venue_exists', 'Зал з такою назвою вже є');
          }
          const max = await tx.sportVenue.aggregate({ _max: { sortOrder: true } });
          return tx.sportVenue.create({
            data: {
              organizationId: '',
              branchId: active.id,
              name: body.name,
              capacity: body.capacity ?? null,
              translations: (body.translations ?? {}) as Prisma.InputJsonValue,
              sortOrder: (max._max.sortOrder ?? -1) + 1,
            },
            select: VENUE,
          });
        },
        { isolationLevel: 'Serializable' },
      ),
    ).catch(stale);
    req.audit = { entity: 'sport-venue', entityId: row.id };
    return reply.status(201).send(row);
  });

  app.patch('/api/sport/venues/:id', write, async (req) => {
    const { id } = validate(req).params(idParam);
    const body = validate(req).body(sportVenuePatch);
    const { scoped, active } = await begin(req, 'write');
    const row = await withConflictRetry(() =>
      scoped.$transaction(
        async (tx) => {
          const own = await tx.sportVenue.findFirst({
            where: { id, ...branchWhere(active) },
            select: { id: true },
          });
          if (!own) throw gone('Зал');
          if (body.name !== undefined) {
            const same = await tx.sportVenue.findFirst({
              where: { name: { equals: body.name, mode: 'insensitive' }, NOT: { id } },
              select: { id: true },
            });
            if (same) throw new AppError(409, 'venue_exists', 'Зал з такою назвою вже є');
          }
          const data: Prisma.SportVenueUncheckedUpdateManyInput = {
            ...(body.name !== undefined ? { name: body.name } : {}),
            ...(body.capacity !== undefined ? { capacity: body.capacity } : {}),
            ...(body.translations !== undefined
              ? { translations: body.translations as Prisma.InputJsonValue }
              : {}),
          };
          await tx.sportVenue.updateMany({ where: { id }, data });
          return tx.sportVenue.findFirstOrThrow({ where: { id }, select: VENUE });
        },
        { isolationLevel: 'Serializable' },
      ),
    ).catch((e: unknown) => {
      // The unique index is the last word when two renames meet; a name of another branch answers the same way.
      if (isUniqueViolation(e)) throw new AppError(409, 'venue_exists', 'Зал з такою назвою вже є');
      return stale(e);
    });
    req.audit = {
      entity: 'sport-venue',
      entityId: id,
      details: { fields: Object.keys(body).sort() },
    };
    return row;
  });

  app.delete('/api/sport/venues/:id', write, async (req, reply) => {
    const { id } = validate(req).params(idParam);
    const { scoped, active } = await begin(req, 'write');
    const unbound = await scoped
      .$transaction(async (tx) => {
        const own = await tx.sportVenue.findFirst({
          where: { id, ...branchWhere(active) },
          select: { id: true },
        });
        if (!own) throw gone('Зал');
        // A venue that sessions or changes point at is not deleted: the schedule would lose its place.
        if (
          (await tx.sportSession.count({ where: { venueId: id } })) > 0 ||
          (await tx.sportChange.count({ where: { venueId: id } })) > 0
        ) {
          throw new AppError(
            409,
            'venue_in_use',
            'У залі є заняття або зміни: спершу перенесіть чи видаліть їх',
          );
        }
        // A screen of the venue falls back to "all venues" (the foreign key is Restrict).
        const screens = await tx.screen.updateMany({
          where: { sportVenueId: id },
          data: { sportVenueId: null },
        });
        await tx.sportVenue.deleteMany({ where: { id } });
        return screens.count;
      })
      .catch((e: unknown) => {
        if (isForeignKeyViolation(e)) {
          throw new AppError(409, 'venue_in_use', 'У залі є заняття або зміни');
        }
        throw e;
      });
    req.audit = { entity: 'sport-venue', entityId: id, details: { unboundScreens: unbound } };
    return reply.status(204).send();
  });

  // ---- Sections -------------------------------------------------------------------------------
  app.post('/api/sport/sections', write, async (req, reply) => {
    const body = validate(req).body(sportSectionInput);
    const { scoped, active } = await begin(req, 'write');
    const row = await withConflictRetry(() =>
      scoped.$transaction(
        async (tx) => {
          if ((await tx.sportSection.count()) >= SPORT_LIMITS.sections) {
            throw new AppError(409, 'section_limit', 'Забагато секцій: перевищено ліміт закладу');
          }
          if (
            await tx.sportSection.findFirst({
              where: { name: { equals: body.name, mode: 'insensitive' } },
              select: { id: true },
            })
          ) {
            throw new AppError(409, 'section_exists', 'Секція з такою назвою вже є');
          }
          const max = await tx.sportSection.aggregate({ _max: { sortOrder: true } });
          return tx.sportSection.create({
            data: {
              organizationId: '',
              branchId: active.id,
              name: body.name,
              ageMin: body.ageMin ?? null,
              ageMax: body.ageMax ?? null,
              level: body.level,
              translations: (body.translations ?? {}) as Prisma.InputJsonValue,
              sortOrder: (max._max.sortOrder ?? -1) + 1,
            },
            select: SECTION,
          });
        },
        { isolationLevel: 'Serializable' },
      ),
    ).catch(stale);
    req.audit = { entity: 'sport-section', entityId: row.id };
    return reply.status(201).send(row);
  });

  app.patch('/api/sport/sections/:id', write, async (req) => {
    const { id } = validate(req).params(idParam);
    const body = validate(req).body(sportSectionPatch);
    const { scoped, active } = await begin(req, 'write');
    const row = await withConflictRetry(() =>
      scoped.$transaction(
        async (tx) => {
          const cur = await tx.sportSection.findFirst({
            where: { id, ...branchWhere(active) },
            select: { ageMin: true, ageMax: true },
          });
          if (!cur) throw gone('Секцію');
          // The range is checked as it will be stored: a patch of one end meets the other stored one.
          const min = body.ageMin !== undefined ? body.ageMin : cur.ageMin;
          const max = body.ageMax !== undefined ? body.ageMax : cur.ageMax;
          if (min !== null && max !== null && min > max) throw ageOrder();
          if (body.name !== undefined) {
            const same = await tx.sportSection.findFirst({
              where: { name: { equals: body.name, mode: 'insensitive' }, NOT: { id } },
              select: { id: true },
            });
            if (same) throw new AppError(409, 'section_exists', 'Секція з такою назвою вже є');
          }
          const data: Prisma.SportSectionUncheckedUpdateManyInput = {
            ...(body.name !== undefined ? { name: body.name } : {}),
            ...(body.ageMin !== undefined ? { ageMin: body.ageMin } : {}),
            ...(body.ageMax !== undefined ? { ageMax: body.ageMax } : {}),
            ...(body.level !== undefined ? { level: body.level } : {}),
            ...(body.translations !== undefined
              ? { translations: body.translations as Prisma.InputJsonValue }
              : {}),
          };
          await tx.sportSection.updateMany({ where: { id }, data });
          return tx.sportSection.findFirstOrThrow({ where: { id }, select: SECTION });
        },
        { isolationLevel: 'Serializable' },
      ),
    ).catch((e: unknown) => {
      if (isUniqueViolation(e)) {
        throw new AppError(409, 'section_exists', 'Секція з такою назвою вже є');
      }
      return stale(e);
    });
    req.audit = {
      entity: 'sport-section',
      entityId: id,
      details: { fields: Object.keys(body).sort() },
    };
    return row;
  });

  app.delete('/api/sport/sections/:id', write, async (req, reply) => {
    const { id } = validate(req).params(idParam);
    const { scoped, active } = await begin(req, 'write');
    const removed = await scoped.$transaction(async (tx) => {
      await ownSection(tx, id, active).catch(() => {
        throw gone('Секцію');
      });
      const sessions = await tx.sportSession.count({ where: { sectionId: id } });
      await tx.sportSection.deleteMany({ where: { id } });
      return sessions;
    });
    req.audit = { entity: 'sport-section', entityId: id, details: { removedSessions: removed } };
    return reply.status(204).send();
  });

  // ---- Sessions -------------------------------------------------------------------------------
  const SESSION = {
    id: true,
    sectionId: true,
    venueId: true,
    weekday: true,
    startTime: true,
    endTime: true,
    coach: true,
    week: true,
    note: true,
    translations: true,
    extra: true,
    section: { select: { name: true, ageMin: true, ageMax: true, level: true } },
    venue: { select: { name: true } },
  } as const;
  const sessionOut = (s: {
    id: string;
    sectionId: string;
    venueId: string;
    weekday: number;
    startTime: string;
    endTime: string;
    coach: string;
    week: string;
    note: string;
    translations: unknown;
    extra: unknown;
    section: { name: string; ageMin: number | null; ageMax: number | null; level: string };
    venue: { name: string };
  }) => ({
    id: s.id,
    sectionId: s.sectionId,
    sectionName: s.section.name,
    ageMin: s.section.ageMin,
    ageMax: s.section.ageMax,
    level: s.section.level,
    venueId: s.venueId,
    venueName: s.venue.name,
    weekday: s.weekday,
    startTime: s.startTime,
    endTime: s.endTime,
    coach: s.coach,
    week: s.week,
    note: s.note,
    translations: s.translations,
    extra: s.extra,
  });

  app.get('/api/sport/sessions', read, async (req, reply) => {
    const q = validate(req).query(sportListQuery);
    const { scoped, inActive } = await begin(req, 'read');
    const rows = await scoped.sportSession.findMany({
      where: {
        ...inActive,
        ...(q.sectionId ? { sectionId: q.sectionId } : {}),
        ...(q.venueId ? { venueId: q.venueId } : {}),
      },
      orderBy: [
        { section: { sortOrder: 'asc' } },
        { weekday: 'asc' },
        { startTime: 'asc' },
        { id: 'asc' },
      ],
      take: SPORT_LIMITS.sessions + 1,
      select: SESSION,
    });
    reply.header('cache-control', 'no-store');
    // One row over the limit only proves that the list is cut: the cabinet says so, nothing is cut silently.
    return {
      items: rows.slice(0, SPORT_LIMITS.sessions).map(sessionOut),
      truncated: rows.length > SPORT_LIMITS.sessions,
    };
  });

  app.post('/api/sport/sessions', write, async (req, reply) => {
    const body = validate(req).body(sportSessionInput);
    const { scoped, active } = await begin(req, 'write');
    const extra = checkExtra(await customFieldsOf(scoped, CP), body.extra);
    const row = await withConflictRetry(() =>
      scoped.$transaction(
        async (tx) => {
          const sec = await ownSection(tx, body.sectionId, active);
          await ownVenue(tx, body.venueId, active);
          if ((await tx.sportSession.count()) >= SPORT_LIMITS.sessions) {
            throw new AppError(409, 'session_limit', 'Забагато занять: перевищено ліміт закладу');
          }
          return tx.sportSession.create({
            data: {
              organizationId: '',
              branchId: sec.branchId,
              sectionId: body.sectionId,
              venueId: body.venueId,
              weekday: body.weekday,
              startTime: body.startTime,
              endTime: body.endTime,
              coach: body.coach,
              week: body.week,
              note: body.note,
              translations: (body.translations ?? {}) as Prisma.InputJsonValue,
              extra: extra as Prisma.InputJsonValue,
            },
            select: SESSION,
          });
        },
        { isolationLevel: 'Serializable' },
      ),
    ).catch(stale);
    req.audit = {
      entity: 'sport-session',
      entityId: row.id,
      details: { sectionId: row.sectionId },
    };
    return reply.status(201).send(sessionOut(row));
  });

  app.patch('/api/sport/sessions/:id', write, async (req) => {
    const { id } = validate(req).params(idParam);
    const body = validate(req).body(sportSessionPatch);
    const { scoped, active, inActive } = await begin(req, 'write');
    const extra = body.extra ? checkExtra(await customFieldsOf(scoped, CP), body.extra) : undefined;
    let droppedChanges = 0;
    const row = await scoped
      .$transaction(async (tx) => {
        droppedChanges = 0;
        const cur = await tx.sportSession.findFirst({
          where: { id, ...inActive },
          select: { startTime: true, endTime: true, weekday: true },
        });
        if (!cur) throw gone('Заняття');
        // Times are checked as they will be stored: a patch of one end meets the other stored one.
        if ((body.startTime ?? cur.startTime) >= (body.endTime ?? cur.endTime)) {
          throw new AppError(400, 'validation_error', 'Початок має бути раніше кінця', [
            { in: 'body', path: 'endTime', message: 'time_order' },
          ]);
        }
        const data: Prisma.SportSessionUncheckedUpdateManyInput = {};
        if (body.sectionId !== undefined) {
          const sec = await ownSection(tx, body.sectionId, active);
          data.sectionId = body.sectionId;
          data.branchId = sec.branchId;
        }
        if (body.venueId !== undefined) {
          await ownVenue(tx, body.venueId, active);
          data.venueId = body.venueId;
        }
        for (const k of ['weekday', 'startTime', 'endTime', 'coach', 'week', 'note'] as const) {
          if (body[k] !== undefined) Object.assign(data, { [k]: body[k] });
        }
        if (body.translations !== undefined) {
          data.translations = body.translations as Prisma.InputJsonValue;
        }
        if (extra !== undefined) data.extra = extra as Prisma.InputJsonValue;
        // A change belongs to one date of the old weekday: on another weekday it would point at a day the
        // session does not run, so it goes with the move (the audit says how many).
        if (body.weekday !== undefined && body.weekday !== cur.weekday) {
          droppedChanges = (await tx.sportChange.deleteMany({ where: { sessionId: id } })).count;
        }
        await tx.sportSession.updateMany({ where: { id, ...inActive }, data });
        return tx.sportSession.findFirstOrThrow({ where: { id }, select: SESSION });
      })
      .catch(stale);
    req.audit = {
      entity: 'sport-session',
      entityId: id,
      details: { fields: Object.keys(body).sort(), droppedChanges },
    };
    return sessionOut(row);
  });

  app.delete('/api/sport/sessions/:id', write, async (req, reply) => {
    const { id } = validate(req).params(idParam);
    const { scoped, inActive } = await begin(req, 'write');
    const r = await scoped.sportSession.deleteMany({ where: { id, ...inActive } });
    if (r.count === 0) throw gone('Заняття');
    req.audit = { entity: 'sport-session', entityId: id };
    return reply.status(204).send();
  });

  // ---- Import ---------------------------------------------------------------------------------
  const importRoute = {
    bodyLimit: IMPORT_BODY,
    onRequest: guard('admin', 'editor'),
    preHandler: async (req: FastifyRequest) => limit(req),
  };

  app.post('/api/sport/sessions/import/preview', importRoute, async (req, reply) => {
    const body = validate(req).body(importBody);
    const { scoped, active } = await begin(req, 'write');
    const report = await runSportImport(
      scoped,
      body.matrix,
      body.mode as SportImportMode,
      active,
      false,
    );
    req.audit = {
      entity: 'sport-import',
      action: 'import-preview',
      details: { rows: report.rows, errors: report.errors.length, mode: body.mode },
    };
    reply.header('cache-control', 'no-store');
    return report;
  });

  app.post('/api/sport/sessions/import', importRoute, async (req, reply) => {
    const body = validate(req).body(importBody);
    const { scoped, active } = await begin(req, 'write');
    const report = await withConflictRetry(() =>
      scoped.$transaction(
        (tx) => runSportImport(tx, body.matrix, body.mode as SportImportMode, active, true),
        { isolationLevel: 'Serializable', timeout: 30_000 },
      ),
    ).catch(stale);
    req.audit = {
      entity: 'sport-import',
      action: 'import',
      details: {
        rows: report.rows,
        sessions: report.sessions,
        newSections: report.newSections.length,
        newVenues: report.newVenues.length,
        removed: report.removed,
        errors: report.errors.length,
        mode: body.mode,
      },
    };
    reply.header('cache-control', 'no-store');
    // A report with errors is a 422: nothing was written.
    return reply.status(report.ok ? 200 : 422).send(report);
  });

  // ---- Changes of a date ----------------------------------------------------------------------
  const CHANGE = {
    id: true,
    sessionId: true,
    date: true,
    cancelled: true,
    venueId: true,
    coach: true,
    startTime: true,
    endTime: true,
    note: true,
    venue: { select: { name: true } },
    session: {
      select: {
        weekday: true,
        startTime: true,
        endTime: true,
        section: { select: { name: true } },
        venue: { select: { name: true } },
      },
    },
  } as const;
  const changeOut = (c: {
    id: string;
    sessionId: string;
    date: Date;
    cancelled: boolean;
    venueId: string | null;
    coach: string;
    startTime: string;
    endTime: string;
    note: string;
    venue: { name: string } | null;
    session: {
      weekday: number;
      startTime: string;
      endTime: string;
      section: { name: string };
      venue: { name: string };
    };
  }) => ({
    id: c.id,
    sessionId: c.sessionId,
    sectionName: c.session.section.name,
    sessionVenueName: c.session.venue.name,
    sessionStartTime: c.session.startTime,
    sessionEndTime: c.session.endTime,
    date: dayText(c.date),
    cancelled: c.cancelled,
    venueId: c.venueId,
    venueName: c.venue?.name ?? null,
    coach: c.coach,
    startTime: c.startTime,
    endTime: c.endTime,
    note: c.note,
  });

  app.get('/api/sport/changes', read, async (req, reply) => {
    const q = validate(req).query(sportListQuery);
    const { scoped, inActive } = await begin(req, 'read');
    const rows = await scoped.sportChange.findMany({
      where: {
        ...inActive,
        // Both filters narrow the same relation: one `session` object, never two that overwrite each other.
        ...(q.sectionId || q.venueId
          ? {
              session: {
                ...(q.sectionId ? { sectionId: q.sectionId } : {}),
                ...(q.venueId ? { venueId: q.venueId } : {}),
              },
            }
          : {}),
        ...(q.from ? { date: { gte: dateOf(q.from) } } : {}),
      },
      orderBy: [{ date: 'asc' }, { id: 'asc' }],
      take: SPORT_LIMITS.changes + 1,
      select: CHANGE,
    });
    reply.header('cache-control', 'no-store');
    return {
      items: rows.slice(0, SPORT_LIMITS.changes).map(changeOut),
      truncated: rows.length > SPORT_LIMITS.changes,
    };
  });

  // One change per session and date: a second one replaces the first (an upsert).
  app.post('/api/sport/changes', write, async (req, reply) => {
    const body = validate(req).body(sportChangeInput);
    const { scoped, active, inActive } = await begin(req, 'write');
    const row = await withConflictRetry(() =>
      scoped.$transaction(
        async (tx) => {
          const ses = await tx.sportSession.findFirst({
            where: { id: body.sessionId, ...inActive },
            select: { id: true, branchId: true, weekday: true },
          });
          if (!ses) throw sessionGone();
          if (weekdayOf(body.date) !== ses.weekday) {
            throw new AppError(
              400,
              'session_not_on_date',
              'У цей день тижня заняття не проходить',
              [{ in: 'body', path: 'date', message: 'weekday_mismatch' }],
            );
          }
          if (body.venueId && !body.cancelled) await ownVenue(tx, body.venueId, active);
          const key = { sessionId: body.sessionId, date: dateOf(body.date) };
          const had = await tx.sportChange.findFirst({ where: key, select: { id: true } });
          if (!had && (await tx.sportChange.count()) >= SPORT_LIMITS.changes) {
            throw new AppError(409, 'change_limit', 'Забагато змін: видаліть старі');
          }
          const off = body.cancelled;
          const data = {
            cancelled: body.cancelled,
            venueId: off ? null : body.venueId,
            coach: off ? '' : body.coach,
            startTime: off ? '' : body.startTime,
            endTime: off ? '' : body.endTime,
            note: body.note,
            translations: (off ? {} : (body.translations ?? {})) as Prisma.InputJsonValue,
          };
          if (had) {
            await tx.sportChange.updateMany({ where: { id: had.id }, data });
            return {
              created: false,
              row: await tx.sportChange.findFirstOrThrow({
                where: { id: had.id },
                select: CHANGE,
              }),
            };
          }
          const created = await tx.sportChange.create({
            data: { organizationId: '', branchId: ses.branchId, ...key, ...data },
            select: CHANGE,
          });
          return { created: true, row: created };
        },
        { isolationLevel: 'Serializable' },
      ),
    ).catch(stale);
    req.audit = { entity: 'sport-change', entityId: row.row.id, details: { date: body.date } };
    return reply.status(row.created ? 201 : 200).send(changeOut(row.row));
  });

  app.delete('/api/sport/changes/:id', write, async (req, reply) => {
    const { id } = validate(req).params(idParam);
    const { scoped, inActive } = await begin(req, 'write');
    const r = await scoped.sportChange.deleteMany({ where: { id, ...inActive } });
    if (r.count === 0) throw gone('Зміну');
    req.audit = { entity: 'sport-change', entityId: id };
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

  app.get('/api/sport/holidays', read, async (req, reply) => {
    const { scoped, inActive } = await begin(req, 'read');
    const rows = await scoped.sportHoliday.findMany({
      where: inActive,
      orderBy: [{ dateFrom: 'asc' }, { id: 'asc' }],
      take: SPORT_LIMITS.holidays,
      select: HOLIDAY,
    });
    reply.header('cache-control', 'no-store');
    return { items: rows.map(holidayOut) };
  });

  app.post('/api/sport/holidays', write, async (req, reply) => {
    const body = validate(req).body(sportHolidayInput);
    const { scoped, active } = await begin(req, 'write');
    const row = await withConflictRetry(() =>
      scoped.$transaction(
        async (tx) => {
          if ((await tx.sportHoliday.count()) >= SPORT_LIMITS.holidays) {
            throw new AppError(409, 'holiday_limit', 'Забагато вихідних: видаліть старі');
          }
          return tx.sportHoliday.create({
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
    req.audit = { entity: 'sport-holiday', entityId: row.id };
    return reply.status(201).send(holidayOut(row));
  });

  app.delete('/api/sport/holidays/:id', write, async (req, reply) => {
    const { id } = validate(req).params(idParam);
    const { scoped, inActive } = await begin(req, 'write');
    const r = await scoped.sportHoliday.deleteMany({ where: { id, ...inActive } });
    if (r.count === 0) throw gone('Вихідний');
    req.audit = { entity: 'sport-holiday', entityId: id };
    return reply.status(204).send();
  });

  // ---- Settings -------------------------------------------------------------------------------
  app.put('/api/sport/settings', write, async (req) => {
    const body = validate(req).body(sportSettingsInput);
    // The parity is one setting of the whole club: a user limited to branches must not change it (ADR 0052).
    if (userBranchLimit(req)) {
      throw new AppError(
        403,
        'branch_forbidden',
        'Параметри розкладу спільні для всього закладу: їх змінює користувач без обмеження філіями',
      );
    }
    const { scoped } = await begin(req, 'write');
    await scoped.sportSettings.upsert({
      where: { organizationId: req.auth!.user.organizationId },
      create: { organizationId: '', swapParity: body.swapParity },
      update: { swapParity: body.swapParity },
    });
    req.audit = { entity: 'sport-settings', details: { swapParity: body.swapParity } };
    return { swapParity: body.swapParity };
  });
}
