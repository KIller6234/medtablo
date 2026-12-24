// Cabinet API of the product `culture` (ADR 0053): halls, events, shows, holidays, settings and the Excel
// import. Administrator and editor write, every role reads; every call checks the access of the product once
// (`assertCultureAccess`) and works inside the active branch of the account.
import {
  CULTURE_LIMITS,
  CULTURE_SHOW_SCHEMA,
  cultureEventInput,
  cultureEventPatch,
  cultureHolidayInput,
  cultureListQuery,
  cultureSettingsInput,
  cultureShowInput,
  cultureShowPatch,
  cultureVenueInput,
  cultureVenuePatch,
  endFromDuration,
  FIELD_LIMITS,
} from '@medtablo/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { guard, tenantDb } from '../auth/index.js';
import type { PrismaClient } from '../db.js';
import { checkExtra, customFieldsOf } from '../sectors/custom-fields.js';
import type { Prisma } from '../generated/prisma/client.js';
import { AppError, validate } from '../http-errors.js';
import type { Entitlements } from '../platform/entitlements/index.js';
import {
  branchWhere,
  resolveActiveBranch,
  userBranchLimit,
  type ActiveBranch,
} from '../switcher/active-branch.js';
import { isForeignKeyViolation, isUniqueViolation, withConflictRetry } from '../tx-errors.js';
import { createLimiter, type ImportRateLimit } from '../user-limiter.js';
import type { SectorNeed } from '../sectors/access-check.js';
import { dateOf, dayText, gone, stale } from '../sectors/errors.js';
import { assertCultureAccess } from './access.js';
import { runCultureImport, type CultureImportMode } from './import-service.js';

const idParam = z.strictObject({ id: z.string().min(1).max(64) });
const importBody = z.strictObject({
  matrix: z
    .array(
      z
        .array(z.union([z.string().max(5000), z.number(), z.boolean(), z.null()]))
        .max(FIELD_LIMITS.fields * 2),
    )
    .max(CULTURE_LIMITS.importRows + 30),
  mode: z.enum(['replace', 'add']).default('replace'),
  /** The number of removals the cabinet confirmed after the preview; a write that would remove another number is refused. */
  expectedRemoved: z.number().int().min(0).max(CULTURE_LIMITS.shows).optional(),
});
const SMALL = 16 * 1024;
const IMPORT_BODY = 4 * 1024 * 1024;
const CP = 'culture';

const eventGone = () => new AppError(404, 'event_not_found', 'Подію не знайдено');
const venueGone = () => new AppError(404, 'venue_not_found', 'Зал не знайдено');
const showGone = () => new AppError(404, 'show_not_found', 'Сеанс не знайдено');
const endRequired = () =>
  new AppError(400, 'end_required', 'Вкажіть кінець або тривалість події', [
    { in: 'body', path: 'endTime', message: 'end_required' },
  ]);
const timeOrder = () =>
  new AppError(400, 'validation_error', 'Початок має бути раніше кінця', [
    { in: 'body', path: 'endTime', message: 'time_order' },
  ]);

export interface CultureDeps {
  db: PrismaClient;
  entitlements: Entitlements;
  importRateLimit?: ImportRateLimit;
  clock: () => number;
}

type Scoped = ReturnType<typeof tenantDb>;

/**
 * Is the name taken (case-insensitive)? Compared as text here, never as a pattern: a `%` or `_` in a name must not
 * match other names, and the rule is the one the import uses (`toLowerCase`).
 */
async function nameTaken<K extends 'name' | 'title'>(
  model: {
    findMany(a: {
      select: Record<K | 'id', true>;
      take: number;
    }): Promise<({ id: string } & Record<K, string>)[]>;
  },
  key: K,
  value: string,
  exceptId?: string,
): Promise<boolean> {
  const rows = await model.findMany({
    select: { id: true, [key]: true } as Record<K | 'id', true>,
    take: CULTURE_LIMITS.events + 1,
  });
  const want = value.toLowerCase();
  return rows.some((r) => r.id !== exceptId && r[key].toLowerCase() === want);
}

export function registerCultureRoutes(app: FastifyInstance, deps: CultureDeps): void {
  const { db, entitlements } = deps;
  const limit = createLimiter(deps.importRateLimit ?? { max: 10, windowMs: 60_000 });
  const read = { onRequest: guard(), bodyLimit: SMALL };
  const write = { onRequest: guard('admin', 'editor'), bodyLimit: SMALL };

  /** Access and branch of a request: the one place that answers "may this account do `need` here". */
  async function begin(req: FastifyRequest, need: SectorNeed) {
    const scoped = tenantDb(req, db);
    const active = await resolveActiveBranch(req, scoped);
    await assertCultureAccess(entitlements, req, need, active.id);
    return { scoped, active, inActive: branchWhere(active) };
  }

  const ownEvent = async (tx: Pick<Scoped, 'cultureEvent'>, id: string, active: ActiveBranch) => {
    const e = await tx.cultureEvent.findFirst({
      where: { id, ...branchWhere(active) },
      select: { id: true, branchId: true, durationMin: true },
    });
    if (!e) throw eventGone();
    return e;
  };
  const ownVenue = async (tx: Pick<Scoped, 'cultureVenue'>, id: string, active: ActiveBranch) => {
    const v = await tx.cultureVenue.findFirst({
      where: { id, ...branchWhere(active) },
      select: { id: true, branchId: true },
    });
    if (!v) throw venueGone();
    return v;
  };

  // ---- Overview -------------------------------------------------------------------------------
  const VENUE = {
    id: true,
    name: true,
    capacity: true,
    sortOrder: true,
    translations: true,
  } as const;
  const EVENT = {
    id: true,
    title: true,
    kind: true,
    ageLimit: true,
    durationMin: true,
    description: true,
    sortOrder: true,
    translations: true,
  } as const;

  app.get('/api/culture/overview', read, async (req, reply) => {
    const { scoped, active, inActive } = await begin(req, 'read');
    const [venues, events, settings, custom] = await Promise.all([
      scoped.cultureVenue.findMany({
        where: inActive,
        orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        take: CULTURE_LIMITS.venues,
        select: VENUE,
      }),
      scoped.cultureEvent.findMany({
        where: inActive,
        orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        take: CULTURE_LIMITS.events,
        select: EVENT,
      }),
      scoped.cultureSettings.findFirst({ select: { horizonDays: true } }),
      customFieldsOf(scoped, CP),
    ]);
    reply.header('cache-control', 'no-store');
    return {
      branchId: active.id,
      venues,
      events,
      settings: { horizonDays: settings?.horizonDays ?? CULTURE_LIMITS.horizonDefault },
      schema: CULTURE_SHOW_SCHEMA,
      customFields: custom,
      limits: CULTURE_LIMITS,
    };
  });

  // ---- Venues ---------------------------------------------------------------------------------
  app.post('/api/culture/venues', write, async (req, reply) => {
    const body = validate(req).body(cultureVenueInput);
    const { scoped, active } = await begin(req, 'write');
    const row = await withConflictRetry(() =>
      scoped.$transaction(
        async (tx) => {
          if ((await tx.cultureVenue.count()) >= CULTURE_LIMITS.venues) {
            throw new AppError(409, 'venue_limit', 'Забагато залів: перевищено ліміт закладу');
          }
          if (await nameTaken(tx.cultureVenue, 'name', body.name)) {
            throw new AppError(409, 'venue_exists', 'Зал з такою назвою вже є');
          }
          const max = await tx.cultureVenue.aggregate({ _max: { sortOrder: true } });
          return tx.cultureVenue.create({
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
    req.audit = { entity: 'culture-venue', entityId: row.id };
    return reply.status(201).send(row);
  });

  app.patch('/api/culture/venues/:id', write, async (req) => {
    const { id } = validate(req).params(idParam);
    const body = validate(req).body(cultureVenuePatch);
    const { scoped, active } = await begin(req, 'write');
    const row = await withConflictRetry(() =>
      scoped.$transaction(
        async (tx) => {
          if (
            !(await tx.cultureVenue.findFirst({
              where: { id, ...branchWhere(active) },
              select: { id: true },
            }))
          ) {
            throw gone('Зал');
          }
          if (body.name !== undefined) {
            const same = await nameTaken(tx.cultureVenue, 'name', body.name, id);
            if (same) throw new AppError(409, 'venue_exists', 'Зал з такою назвою вже є');
          }
          const data: Prisma.CultureVenueUncheckedUpdateManyInput = {
            ...(body.name !== undefined ? { name: body.name } : {}),
            ...(body.capacity !== undefined ? { capacity: body.capacity } : {}),
            ...(body.translations !== undefined
              ? { translations: body.translations as Prisma.InputJsonValue }
              : {}),
          };
          await tx.cultureVenue.updateMany({ where: { id }, data });
          return tx.cultureVenue.findFirstOrThrow({ where: { id }, select: VENUE });
        },
        { isolationLevel: 'Serializable' },
      ),
    ).catch((e: unknown) => {
      // The unique index is the last word when two renames meet; a name of another branch answers the same way.
      if (isUniqueViolation(e)) throw new AppError(409, 'venue_exists', 'Зал з такою назвою вже є');
      return stale(e);
    });
    req.audit = {
      entity: 'culture-venue',
      entityId: id,
      details: { fields: Object.keys(body).sort() },
    };
    return row;
  });

  app.delete('/api/culture/venues/:id', write, async (req, reply) => {
    const { id } = validate(req).params(idParam);
    const { scoped, active } = await begin(req, 'write');
    const unbound = await scoped
      .$transaction(async (tx) => {
        if (
          !(await tx.cultureVenue.findFirst({
            where: { id, ...branchWhere(active) },
            select: { id: true },
          }))
        ) {
          throw gone('Зал');
        }
        // A hall that shows point at is not deleted: the poster would lose its place.
        if ((await tx.cultureShow.count({ where: { venueId: id } })) > 0) {
          throw new AppError(
            409,
            'venue_in_use',
            'У залі є сеанси: спершу перенесіть чи видаліть їх',
          );
        }
        // A screen of the hall falls back to "all halls" (the foreign key is Restrict).
        const screens = await tx.screen.updateMany({
          where: { cultureVenueId: id },
          data: { cultureVenueId: null },
        });
        await tx.cultureVenue.deleteMany({ where: { id } });
        return screens.count;
      })
      .catch((e: unknown) => {
        if (isForeignKeyViolation(e)) throw new AppError(409, 'venue_in_use', 'У залі є сеанси');
        throw e;
      });
    req.audit = { entity: 'culture-venue', entityId: id, details: { unboundScreens: unbound } };
    return reply.status(204).send();
  });

  // ---- Events ---------------------------------------------------------------------------------
  app.post('/api/culture/events', write, async (req, reply) => {
    const body = validate(req).body(cultureEventInput);
    const { scoped, active } = await begin(req, 'write');
    const row = await withConflictRetry(() =>
      scoped.$transaction(
        async (tx) => {
          if ((await tx.cultureEvent.count()) >= CULTURE_LIMITS.events) {
            throw new AppError(409, 'event_limit', 'Забагато подій: перевищено ліміт закладу');
          }
          if (await nameTaken(tx.cultureEvent, 'title', body.title)) {
            throw new AppError(409, 'event_exists', 'Подія з такою назвою вже є');
          }
          const max = await tx.cultureEvent.aggregate({ _max: { sortOrder: true } });
          return tx.cultureEvent.create({
            data: {
              organizationId: '',
              branchId: active.id,
              title: body.title,
              kind: body.kind,
              ageLimit: body.ageLimit,
              durationMin: body.durationMin ?? null,
              description: body.description,
              translations: (body.translations ?? {}) as Prisma.InputJsonValue,
              sortOrder: (max._max.sortOrder ?? -1) + 1,
            },
            select: EVENT,
          });
        },
        { isolationLevel: 'Serializable' },
      ),
    ).catch(stale);
    req.audit = { entity: 'culture-event', entityId: row.id };
    return reply.status(201).send(row);
  });

  app.patch('/api/culture/events/:id', write, async (req) => {
    const { id } = validate(req).params(idParam);
    const body = validate(req).body(cultureEventPatch);
    const { scoped, active } = await begin(req, 'write');
    const row = await withConflictRetry(() =>
      scoped.$transaction(
        async (tx) => {
          if (
            !(await tx.cultureEvent.findFirst({
              where: { id, ...branchWhere(active) },
              select: { id: true },
            }))
          ) {
            throw gone('Подію');
          }
          if (body.title !== undefined) {
            const same = await nameTaken(tx.cultureEvent, 'title', body.title, id);
            if (same) throw new AppError(409, 'event_exists', 'Подія з такою назвою вже є');
          }
          const data: Prisma.CultureEventUncheckedUpdateManyInput = {
            ...(body.title !== undefined ? { title: body.title } : {}),
            ...(body.kind !== undefined ? { kind: body.kind } : {}),
            ...(body.ageLimit !== undefined ? { ageLimit: body.ageLimit } : {}),
            ...(body.durationMin !== undefined ? { durationMin: body.durationMin } : {}),
            ...(body.description !== undefined ? { description: body.description } : {}),
            ...(body.translations !== undefined
              ? { translations: body.translations as Prisma.InputJsonValue }
              : {}),
          };
          await tx.cultureEvent.updateMany({ where: { id }, data });
          return tx.cultureEvent.findFirstOrThrow({ where: { id }, select: EVENT });
        },
        { isolationLevel: 'Serializable' },
      ),
    ).catch((e: unknown) => {
      if (isUniqueViolation(e)) {
        throw new AppError(409, 'event_exists', 'Подія з такою назвою вже є');
      }
      return stale(e);
    });
    req.audit = {
      entity: 'culture-event',
      entityId: id,
      details: { fields: Object.keys(body).sort() },
    };
    return row;
  });

  app.delete('/api/culture/events/:id', write, async (req, reply) => {
    const { id } = validate(req).params(idParam);
    const { scoped, active } = await begin(req, 'write');
    const removed = await scoped.$transaction(async (tx) => {
      await ownEvent(tx, id, active).catch(() => {
        throw gone('Подію');
      });
      const shows = await tx.cultureShow.count({ where: { eventId: id } });
      await tx.cultureEvent.deleteMany({ where: { id } });
      return shows;
    });
    req.audit = { entity: 'culture-event', entityId: id, details: { removedShows: removed } };
    return reply.status(204).send();
  });

  // ---- Shows ----------------------------------------------------------------------------------
  const SHOW = {
    id: true,
    eventId: true,
    venueId: true,
    date: true,
    startTime: true,
    endTime: true,
    price: true,
    status: true,
    note: true,
    translations: true,
    extra: true,
    event: { select: { title: true, kind: true, ageLimit: true, durationMin: true } },
    venue: { select: { name: true } },
  } as const;
  const showOut = (s: {
    id: string;
    eventId: string;
    venueId: string;
    date: Date;
    startTime: string;
    endTime: string;
    price: string;
    status: string;
    note: string;
    translations: unknown;
    extra: unknown;
    event: { title: string; kind: string; ageLimit: string; durationMin: number | null };
    venue: { name: string };
  }) => ({
    id: s.id,
    eventId: s.eventId,
    eventTitle: s.event.title,
    kind: s.event.kind,
    ageLimit: s.event.ageLimit,
    durationMin: s.event.durationMin,
    venueId: s.venueId,
    venueName: s.venue.name,
    date: dayText(s.date),
    startTime: s.startTime,
    endTime: s.endTime,
    price: s.price,
    status: s.status,
    note: s.note,
    translations: s.translations,
    extra: s.extra,
  });

  app.get('/api/culture/shows', read, async (req, reply) => {
    const q = validate(req).query(cultureListQuery);
    const { scoped, inActive } = await begin(req, 'read');
    const rows = await scoped.cultureShow.findMany({
      where: {
        ...inActive,
        ...(q.eventId ? { eventId: q.eventId } : {}),
        ...(q.venueId ? { venueId: q.venueId } : {}),
        ...(q.from || q.to
          ? {
              date: {
                ...(q.from ? { gte: dateOf(q.from) } : {}),
                ...(q.to ? { lte: dateOf(q.to) } : {}),
              },
            }
          : {}),
      },
      orderBy: [{ date: 'asc' }, { startTime: 'asc' }, { id: 'asc' }],
      take: CULTURE_LIMITS.listShows + 1,
      select: SHOW,
    });
    reply.header('cache-control', 'no-store');
    // One row over the limit only proves that the list is cut: the cabinet says so, nothing is cut silently.
    return {
      items: rows.slice(0, CULTURE_LIMITS.listShows).map(showOut),
      truncated: rows.length > CULTURE_LIMITS.listShows,
    };
  });

  app.post('/api/culture/shows', write, async (req, reply) => {
    const body = validate(req).body(cultureShowInput);
    const { scoped, active } = await begin(req, 'write');
    const extra = checkExtra(await customFieldsOf(scoped, CP), body.extra);
    const row = await withConflictRetry(() =>
      scoped.$transaction(
        async (tx) => {
          const event = await ownEvent(tx, body.eventId, active);
          await ownVenue(tx, body.venueId, active);
          // An empty end is the start plus the duration of the event.
          const endTime = body.endTime || endFromDuration(body.startTime, event.durationMin);
          if (!endTime) throw endRequired();
          if (body.startTime >= endTime) throw timeOrder();
          if ((await tx.cultureShow.count()) >= CULTURE_LIMITS.shows) {
            throw new AppError(409, 'show_limit', 'Забагато сеансів: перевищено ліміт закладу');
          }
          // The same event, hall, date and start is the same show (the import treats it so).
          if (
            await tx.cultureShow.findFirst({
              where: {
                eventId: body.eventId,
                venueId: body.venueId,
                date: dateOf(body.date),
                startTime: body.startTime,
              },
              select: { id: true },
            })
          ) {
            throw new AppError(
              409,
              'show_exists',
              'Такий сеанс уже є: та сама подія, зал, дата й початок',
            );
          }
          return tx.cultureShow.create({
            data: {
              organizationId: '',
              branchId: event.branchId,
              eventId: body.eventId,
              venueId: body.venueId,
              date: dateOf(body.date),
              startTime: body.startTime,
              endTime,
              price: body.price,
              status: body.status,
              note: body.note,
              translations: (body.translations ?? {}) as Prisma.InputJsonValue,
              extra: extra as Prisma.InputJsonValue,
            },
            select: SHOW,
          });
        },
        { isolationLevel: 'Serializable' },
      ),
    ).catch(stale);
    req.audit = {
      entity: 'culture-show',
      entityId: row.id,
      details: { eventId: row.eventId, status: row.status },
    };
    return reply.status(201).send(showOut(row));
  });

  app.patch('/api/culture/shows/:id', write, async (req) => {
    const { id } = validate(req).params(idParam);
    const body = validate(req).body(cultureShowPatch);
    const { scoped, active, inActive } = await begin(req, 'write');
    const extra = body.extra ? checkExtra(await customFieldsOf(scoped, CP), body.extra) : undefined;
    const row = await withConflictRetry(() =>
      scoped.$transaction(
        async (tx) => {
          const cur = await tx.cultureShow.findFirst({
            where: { id, ...inActive },
            select: { eventId: true, startTime: true, endTime: true },
          });
          if (!cur) throw showGone();
          const data: Prisma.CultureShowUncheckedUpdateManyInput = {};
          let eventDuration: number | null | undefined;
          if (body.eventId !== undefined) {
            const event = await ownEvent(tx, body.eventId, active);
            data.eventId = body.eventId;
            data.branchId = event.branchId;
            eventDuration = event.durationMin;
          }
          if (body.venueId !== undefined) {
            await ownVenue(tx, body.venueId, active);
            data.venueId = body.venueId;
          }
          // Times are checked as they will be stored: a patch of one end meets the other stored one.
          const start = body.startTime ?? cur.startTime;
          let end = body.endTime === undefined ? cur.endTime : body.endTime;
          if (end === '') {
            if (eventDuration === undefined) {
              eventDuration = (
                await ownEvent(tx, data.eventId ? String(data.eventId) : cur.eventId, active)
              ).durationMin;
            }
            end = endFromDuration(start, eventDuration) ?? '';
            if (end === '') throw endRequired();
          }
          if (start >= end) throw timeOrder();
          if (body.startTime !== undefined) data.startTime = body.startTime;
          if (body.startTime !== undefined || body.endTime !== undefined) data.endTime = end;
          if (body.date !== undefined) data.date = dateOf(body.date);
          for (const k of ['price', 'status', 'note'] as const) {
            if (body[k] !== undefined) Object.assign(data, { [k]: body[k] });
          }
          if (body.translations !== undefined) {
            data.translations = body.translations as Prisma.InputJsonValue;
          }
          if (extra !== undefined) data.extra = extra as Prisma.InputJsonValue;
          await tx.cultureShow.updateMany({ where: { id, ...inActive }, data });
          return tx.cultureShow.findFirstOrThrow({ where: { id }, select: SHOW });
        },
        { isolationLevel: 'Serializable' },
      ),
    ).catch(stale);
    req.audit = {
      entity: 'culture-show',
      entityId: id,
      details: { fields: Object.keys(body).sort() },
    };
    return showOut(row);
  });

  app.delete('/api/culture/shows/:id', write, async (req, reply) => {
    const { id } = validate(req).params(idParam);
    const { scoped, inActive } = await begin(req, 'write');
    const r = await scoped.cultureShow.deleteMany({ where: { id, ...inActive } });
    if (r.count === 0) throw showGone();
    req.audit = { entity: 'culture-show', entityId: id };
    return reply.status(204).send();
  });

  // ---- Import ---------------------------------------------------------------------------------
  const importRoute = {
    bodyLimit: IMPORT_BODY,
    onRequest: guard('admin', 'editor'),
    preHandler: async (req: FastifyRequest) => limit(req),
  };

  app.post('/api/culture/shows/import/preview', importRoute, async (req, reply) => {
    const body = validate(req).body(importBody);
    const { scoped, active } = await begin(req, 'write');
    const report = await runCultureImport(
      scoped,
      body.matrix,
      body.mode as CultureImportMode,
      active,
      false,
      { nowMs: deps.clock() },
    );
    req.audit = {
      entity: 'culture-import',
      action: 'import-preview',
      details: { rows: report.rows, errors: report.errors.length, mode: body.mode },
    };
    reply.header('cache-control', 'no-store');
    return report;
  });

  app.post('/api/culture/shows/import', importRoute, async (req, reply) => {
    const body = validate(req).body(importBody);
    const { scoped, active } = await begin(req, 'write');
    const report = await withConflictRetry(() =>
      scoped.$transaction(
        (tx) =>
          runCultureImport(tx, body.matrix, body.mode as CultureImportMode, active, true, {
            nowMs: deps.clock(),
            expectedRemoved: body.expectedRemoved,
          }),
        { isolationLevel: 'Serializable', timeout: 60_000 },
      ),
    ).catch(stale);
    req.audit = {
      entity: 'culture-import',
      action: 'import',
      details: {
        rows: report.rows,
        shows: report.shows,
        newEvents: report.newEvents.length,
        newVenues: report.newVenues.length,
        removed: report.removed,
        removedMarked: report.removedMarked,
        updatedShows: report.updatedShows,
        errors: report.errors.length,
        mode: body.mode,
      },
    };
    reply.header('cache-control', 'no-store');
    // A report with errors is a 422: nothing was written.
    return reply.status(report.ok ? 200 : 422).send(report);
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

  app.get('/api/culture/holidays', read, async (req, reply) => {
    const { scoped, inActive } = await begin(req, 'read');
    const rows = await scoped.cultureHoliday.findMany({
      where: inActive,
      orderBy: [{ dateFrom: 'asc' }, { id: 'asc' }],
      take: CULTURE_LIMITS.holidays,
      select: HOLIDAY,
    });
    reply.header('cache-control', 'no-store');
    return { items: rows.map(holidayOut) };
  });

  app.post('/api/culture/holidays', write, async (req, reply) => {
    const body = validate(req).body(cultureHolidayInput);
    const { scoped, active } = await begin(req, 'write');
    const row = await withConflictRetry(() =>
      scoped.$transaction(
        async (tx) => {
          if ((await tx.cultureHoliday.count()) >= CULTURE_LIMITS.holidays) {
            throw new AppError(409, 'holiday_limit', 'Забагато вихідних: видаліть старі');
          }
          return tx.cultureHoliday.create({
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
    req.audit = { entity: 'culture-holiday', entityId: row.id };
    return reply.status(201).send(holidayOut(row));
  });

  app.delete('/api/culture/holidays/:id', write, async (req, reply) => {
    const { id } = validate(req).params(idParam);
    const { scoped, inActive } = await begin(req, 'write');
    const r = await scoped.cultureHoliday.deleteMany({ where: { id, ...inActive } });
    if (r.count === 0) throw gone('Вихідний');
    req.audit = { entity: 'culture-holiday', entityId: id };
    return reply.status(204).send();
  });

  // ---- Settings -------------------------------------------------------------------------------
  app.put('/api/culture/settings', write, async (req) => {
    const body = validate(req).body(cultureSettingsInput);
    // The horizon is one setting of the whole venue: a user limited to branches must not change it (ADR 0053).
    if (userBranchLimit(req)) {
      throw new AppError(
        403,
        'branch_forbidden',
        'Параметри афіші спільні для всього закладу: їх змінює користувач без обмеження філіями',
      );
    }
    const { scoped } = await begin(req, 'write');
    const save = () =>
      scoped.cultureSettings.upsert({
        where: { organizationId: req.auth!.user.organizationId },
        create: { organizationId: '', horizonDays: body.horizonDays },
        update: { horizonDays: body.horizonDays },
      });
    // Two first saves at once: the loser's insert hits the unique key, and a second try updates.
    await save().catch((e: unknown) => {
      if (isUniqueViolation(e)) return save();
      throw e;
    });
    req.audit = { entity: 'culture-settings', details: { horizonDays: body.horizonDays } };
    return { horizonDays: body.horizonDays };
  });
}
