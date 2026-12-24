// Cabinet API of the product `transport` (ADR 0054): stops, routes, departures, changes of a date, holidays,
// settings and the Excel import. Administrator and editor write, every role reads; every call checks the access of
// the product once (`assertTransportAccess`) and works inside the active branch of the account.
import {
  addDays,
  kyivMoment,
  FIELD_LIMITS,
  TRANSPORT_DEPARTURE_SCHEMA,
  TRANSPORT_LIMITS,
  TRANSPORT_SETTINGS_DEFAULT,
  runsOnWeekday,
  weekdayOf,
  transportChangeInput,
  transportChangeQuery,
  transportDepartureInput,
  transportDeparturePatch,
  transportHolidayInput,
  transportListQuery,
  transportRouteInput,
  transportRoutePatch,
  transportSettingsInput,
  transportStopInput,
  transportStopPatch,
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
import { nameTaken } from '../sectors/names.js';
import { assertTransportAccess } from './access.js';
import { runTransportImport, type TransportImportMode } from './import-service.js';

const idParam = z.strictObject({ id: z.string().min(1).max(64) });
const importBody = z.strictObject({
  matrix: z
    .array(
      z
        .array(z.union([z.string().max(5000), z.number(), z.boolean(), z.null()]))
        .max(FIELD_LIMITS.fields * 2),
    )
    .max(TRANSPORT_LIMITS.importRows + 30),
  mode: z.enum(['replace', 'add']).default('replace'),
  /** What the cabinet confirmed after the preview; a write that would remove another number is refused. */
  expectedRemoved: z.number().int().min(0).max(TRANSPORT_LIMITS.departures).optional(),
  expectedRemovedChanges: z.number().int().min(0).max(TRANSPORT_LIMITS.changes).optional(),
  expectedRemovedMarked: z.number().int().min(0).max(TRANSPORT_LIMITS.departures).optional(),
});
const SMALL = 16 * 1024;
const IMPORT_BODY = 4 * 1024 * 1024;
const CP = 'transport';

const routeGone = () => new AppError(404, 'route_not_found', 'Маршрут не знайдено');
const stopGone = () => new AppError(404, 'stop_not_found', 'Зупинку не знайдено');
const departureGone = () => new AppError(404, 'departure_not_found', 'Відправлення не знайдено');
const stopExists = () => new AppError(409, 'stop_exists', 'Зупинка з такою назвою вже є');
const routeExists = () => new AppError(409, 'route_exists', 'Маршрут з такою назвою вже є');
const field = (path: string, message: string) => [{ in: 'body', path, message }];
const daysOrDate = () =>
  new AppError(
    400,
    'validation_error',
    'Вкажіть або дні тижня, або одну дату',
    field('days', 'days_or_date'),
  );
const delayRule = () =>
  new AppError(
    400,
    'validation_error',
    'Затримка в хвилинах потрібна саме зі станом «Затримка»',
    field('delayMin', 'delay_status'),
  );

export interface TransportDeps {
  db: PrismaClient;
  entitlements: Entitlements;
  importRateLimit?: ImportRateLimit;
  clock: () => number;
}

type Scoped = ReturnType<typeof tenantDb>;

export function registerTransportRoutes(app: FastifyInstance, deps: TransportDeps): void {
  const { db, entitlements } = deps;
  const limit = createLimiter(deps.importRateLimit ?? { max: 10, windowMs: 60_000 });
  const read = { onRequest: guard(), bodyLimit: SMALL };
  const write = { onRequest: guard('admin', 'editor'), bodyLimit: SMALL };

  /** Access and branch of a request: the one place that answers "may this account do `need` here". */
  async function begin(req: FastifyRequest, need: SectorNeed) {
    const scoped = tenantDb(req, db);
    const active = await resolveActiveBranch(req, scoped);
    await assertTransportAccess(entitlements, req, need, active.id);
    return { scoped, active, inActive: branchWhere(active) };
  }

  const ownRoute = async (tx: Pick<Scoped, 'transportRoute'>, id: string, active: ActiveBranch) => {
    const r = await tx.transportRoute.findFirst({
      where: { id, ...branchWhere(active) },
      select: { id: true, branchId: true },
    });
    if (!r) throw routeGone();
    return r;
  };
  const ownStop = async (tx: Pick<Scoped, 'transportStop'>, id: string, active: ActiveBranch) => {
    const s = await tx.transportStop.findFirst({
      where: { id, ...branchWhere(active) },
      select: { id: true, branchId: true },
    });
    if (!s) throw stopGone();
    return s;
  };

  // ---- Overview -------------------------------------------------------------------------------
  const STOP = {
    id: true,
    name: true,
    platforms: true,
    sortOrder: true,
    translations: true,
  } as const;
  const ROUTE = {
    id: true,
    name: true,
    carrier: true,
    kind: true,
    destination: true,
    sortOrder: true,
    translations: true,
  } as const;

  app.get('/api/transport/overview', read, async (req, reply) => {
    const { scoped, active, inActive } = await begin(req, 'read');
    const [stops, routes, settings, custom] = await Promise.all([
      scoped.transportStop.findMany({
        where: inActive,
        orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        take: TRANSPORT_LIMITS.stops,
        select: STOP,
      }),
      scoped.transportRoute.findMany({
        where: inActive,
        orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        take: TRANSPORT_LIMITS.routes,
        select: { ...ROUTE, _count: { select: { departures: true } } },
      }),
      scoped.transportSettings.findFirst({
        select: { pageSize: true, soonMin: true, horizonHours: true, groupBy: true },
      }),
      customFieldsOf(scoped, CP),
    ]);
    reply.header('cache-control', 'no-store');
    return {
      branchId: active.id,
      stops,
      // The cabinet names how many departures a route removal takes with it (and sends it back, S5).
      routes: routes.map(({ _count, ...r }) => ({ ...r, departures: _count.departures })),
      settings: { ...TRANSPORT_SETTINGS_DEFAULT, ...(settings ?? {}) },
      schema: TRANSPORT_DEPARTURE_SCHEMA,
      customFields: custom,
      limits: TRANSPORT_LIMITS,
    };
  });

  // ---- Stops ----------------------------------------------------------------------------------
  app.post('/api/transport/stops', write, async (req, reply) => {
    const body = validate(req).body(transportStopInput);
    const { scoped, active } = await begin(req, 'write');
    const row = await withConflictRetry(() =>
      scoped.$transaction(
        async (tx) => {
          if ((await tx.transportStop.count()) >= TRANSPORT_LIMITS.stops) {
            throw new AppError(409, 'stop_limit', 'Забагато зупинок: перевищено ліміт закладу');
          }
          if (await nameTaken(tx.transportStop, 'name', body.name, TRANSPORT_LIMITS.stops)) {
            throw stopExists();
          }
          const max = await tx.transportStop.aggregate({ _max: { sortOrder: true } });
          return tx.transportStop.create({
            data: {
              organizationId: '',
              branchId: active.id,
              name: body.name,
              platforms: body.platforms ?? null,
              translations: (body.translations ?? {}) as Prisma.InputJsonValue,
              sortOrder: (max._max.sortOrder ?? -1) + 1,
            },
            select: STOP,
          });
        },
        { isolationLevel: 'Serializable' },
      ),
    ).catch(stale);
    req.audit = { entity: 'transport-stop', entityId: row.id };
    return reply.status(201).send(row);
  });

  app.patch('/api/transport/stops/:id', write, async (req) => {
    const { id } = validate(req).params(idParam);
    const body = validate(req).body(transportStopPatch);
    const { scoped, active } = await begin(req, 'write');
    const row = await withConflictRetry(() =>
      scoped.$transaction(
        async (tx) => {
          await ownStop(tx, id, active).catch(() => {
            throw gone('Зупинку');
          });
          if (
            body.name !== undefined &&
            (await nameTaken(tx.transportStop, 'name', body.name, TRANSPORT_LIMITS.stops, id))
          ) {
            throw stopExists();
          }
          const data: Prisma.TransportStopUncheckedUpdateManyInput = {
            ...(body.name !== undefined ? { name: body.name } : {}),
            ...(body.platforms !== undefined ? { platforms: body.platforms } : {}),
            ...(body.translations !== undefined
              ? { translations: body.translations as Prisma.InputJsonValue }
              : {}),
          };
          await tx.transportStop.updateMany({ where: { id }, data });
          return tx.transportStop.findFirstOrThrow({ where: { id }, select: STOP });
        },
        { isolationLevel: 'Serializable' },
      ),
    ).catch((e: unknown) => {
      // The unique index is the last word when two renames meet; a name of another branch answers the same way.
      if (isUniqueViolation(e)) throw stopExists();
      return stale(e);
    });
    req.audit = {
      entity: 'transport-stop',
      entityId: id,
      details: { fields: Object.keys(body).sort() },
    };
    return row;
  });

  app.delete('/api/transport/stops/:id', write, async (req, reply) => {
    const { id } = validate(req).params(idParam);
    const { scoped, active } = await begin(req, 'write');
    const unbound = await scoped
      .$transaction(async (tx) => {
        await ownStop(tx, id, active).catch(() => {
          throw gone('Зупинку');
        });
        // A stop that departures point at is not deleted: the timetable would lose its place.
        if ((await tx.transportDeparture.count({ where: { stopId: id } })) > 0) {
          throw new AppError(
            409,
            'stop_in_use',
            'На зупинці є відправлення: спершу видаліть чи перенесіть їх',
          );
        }
        // A screen of the stop falls back to "all stops" (the foreign key is Restrict).
        const screens = await tx.screen.updateMany({
          where: { transportStopId: id },
          data: { transportStopId: null },
        });
        await tx.transportStop.deleteMany({ where: { id } });
        return screens.count;
      })
      .catch((e: unknown) => {
        if (isForeignKeyViolation(e))
          throw new AppError(409, 'stop_in_use', 'На зупинці є відправлення');
        throw e;
      });
    req.audit = { entity: 'transport-stop', entityId: id, details: { unboundScreens: unbound } };
    return reply.status(204).send();
  });

  // ---- Routes ---------------------------------------------------------------------------------
  app.post('/api/transport/routes', write, async (req, reply) => {
    const body = validate(req).body(transportRouteInput);
    const { scoped, active } = await begin(req, 'write');
    const row = await withConflictRetry(() =>
      scoped.$transaction(
        async (tx) => {
          if ((await tx.transportRoute.count()) >= TRANSPORT_LIMITS.routes) {
            throw new AppError(409, 'route_limit', 'Забагато маршрутів: перевищено ліміт закладу');
          }
          if (await nameTaken(tx.transportRoute, 'name', body.name, TRANSPORT_LIMITS.routes)) {
            throw routeExists();
          }
          const max = await tx.transportRoute.aggregate({ _max: { sortOrder: true } });
          return tx.transportRoute.create({
            data: {
              organizationId: '',
              branchId: active.id,
              name: body.name,
              carrier: body.carrier,
              kind: body.kind,
              destination: body.destination,
              translations: (body.translations ?? {}) as Prisma.InputJsonValue,
              sortOrder: (max._max.sortOrder ?? -1) + 1,
            },
            select: ROUTE,
          });
        },
        { isolationLevel: 'Serializable' },
      ),
    ).catch(stale);
    req.audit = { entity: 'transport-route', entityId: row.id };
    return reply.status(201).send(row);
  });

  app.patch('/api/transport/routes/:id', write, async (req) => {
    const { id } = validate(req).params(idParam);
    const body = validate(req).body(transportRoutePatch);
    const { scoped, active } = await begin(req, 'write');
    const row = await withConflictRetry(() =>
      scoped.$transaction(
        async (tx) => {
          await ownRoute(tx, id, active).catch(() => {
            throw gone('Маршрут');
          });
          if (
            body.name !== undefined &&
            (await nameTaken(tx.transportRoute, 'name', body.name, TRANSPORT_LIMITS.routes, id))
          ) {
            throw routeExists();
          }
          const data: Prisma.TransportRouteUncheckedUpdateManyInput = {
            ...(body.name !== undefined ? { name: body.name } : {}),
            ...(body.carrier !== undefined ? { carrier: body.carrier } : {}),
            ...(body.kind !== undefined ? { kind: body.kind } : {}),
            ...(body.destination !== undefined ? { destination: body.destination } : {}),
            ...(body.translations !== undefined
              ? { translations: body.translations as Prisma.InputJsonValue }
              : {}),
          };
          await tx.transportRoute.updateMany({ where: { id }, data });
          return tx.transportRoute.findFirstOrThrow({ where: { id }, select: ROUTE });
        },
        { isolationLevel: 'Serializable' },
      ),
    ).catch((e: unknown) => {
      if (isUniqueViolation(e)) throw routeExists();
      return stale(e);
    });
    req.audit = {
      entity: 'transport-route',
      entityId: id,
      details: { fields: Object.keys(body).sort() },
    };
    return row;
  });

  app.delete('/api/transport/routes/:id', write, async (req, reply) => {
    const { id } = validate(req).params(idParam);
    // What the cabinet showed in the confirmation; a route that gained departures since is a new question.
    const { expectedDepartures } = validate(req).query(
      z.strictObject({
        expectedDepartures: z.coerce.number().int().min(0).max(TRANSPORT_LIMITS.departures),
      }),
    );
    const { scoped, active } = await begin(req, 'write');
    const removed = await withConflictRetry(() =>
      scoped.$transaction(
        async (tx) => {
          await ownRoute(tx, id, active).catch(() => {
            throw gone('Маршрут');
          });
          const departures = await tx.transportDeparture.count({ where: { routeId: id } });
          if (departures !== expectedDepartures) {
            throw new AppError(
              409,
              'route_changed',
              'У маршруту змінилася кількість відправлень: відкрийте підтвердження ще раз',
            );
          }
          await tx.transportRoute.deleteMany({ where: { id } });
          return departures;
        },
        { isolationLevel: 'Serializable' },
      ),
    ).catch(stale);
    req.audit = {
      entity: 'transport-route',
      entityId: id,
      details: { removedDepartures: removed },
    };
    return reply.status(204).send();
  });

  // ---- Departures -----------------------------------------------------------------------------
  const DEPARTURE = {
    id: true,
    routeId: true,
    stopId: true,
    platform: true,
    days: true,
    date: true,
    time: true,
    arrive: true,
    status: true,
    delayMin: true,
    note: true,
    translations: true,
    extra: true,
    route: { select: { name: true, carrier: true, kind: true, destination: true } },
    stop: { select: { name: true } },
  } as const;
  const departureOut = (d: {
    id: string;
    routeId: string;
    stopId: string;
    platform: string;
    days: number;
    date: Date | null;
    time: string;
    arrive: string;
    status: string;
    delayMin: number | null;
    note: string;
    translations: unknown;
    extra: unknown;
    route: { name: string; carrier: string; kind: string; destination: string };
    stop: { name: string };
  }) => ({
    id: d.id,
    routeId: d.routeId,
    routeName: d.route.name,
    carrier: d.route.carrier,
    kind: d.route.kind,
    destination: d.route.destination,
    stopId: d.stopId,
    stopName: d.stop.name,
    platform: d.platform,
    days: d.days,
    date: d.date ? dayText(d.date) : null,
    time: d.time,
    arrive: d.arrive,
    status: d.status,
    delayMin: d.delayMin,
    note: d.note,
    translations: d.translations,
    extra: d.extra,
  });

  app.get('/api/transport/departures', read, async (req, reply) => {
    const q = validate(req).query(transportListQuery);
    const { scoped, inActive } = await begin(req, 'read');
    const rows = await scoped.transportDeparture.findMany({
      where: {
        ...inActive,
        ...(q.routeId ? { routeId: q.routeId } : {}),
        ...(q.stopId ? { stopId: q.stopId } : {}),
      },
      orderBy: [{ time: 'asc' }, { id: 'asc' }],
      take: TRANSPORT_LIMITS.listDepartures + 1,
      select: DEPARTURE,
    });
    reply.header('cache-control', 'no-store');
    // One row over the limit only proves that the list is cut: the cabinet says so, nothing is cut silently.
    return {
      items: rows.slice(0, TRANSPORT_LIMITS.listDepartures).map(departureOut),
      truncated: rows.length > TRANSPORT_LIMITS.listDepartures,
    };
  });

  /** A one-date trip older than 30 days (Kyiv) is a typo in the year, not a timetable (P1, ADR 0054). */
  const assertDateNotOld = (date: string | null | undefined) => {
    if (!date) return;
    const oldest = addDays(kyivMoment(deps.clock()).date, -TRANSPORT_LIMITS.importPastDays);
    if (date < oldest) {
      throw new AppError(
        400,
        'validation_error',
        'Дата надто давня (понад 30 днів тому)',
        field('date', 'date_too_old'),
      );
    }
  };

  /** The same route, stop, time and days (or date) is the same departure (the import treats it so). */
  const slotTaken = async (
    tx: Pick<Scoped, 'transportDeparture'>,
    s: { routeId: string; stopId: string; time: string; days: number; date: string | null },
    exceptId?: string,
  ) =>
    (await tx.transportDeparture.findFirst({
      where: {
        routeId: s.routeId,
        stopId: s.stopId,
        time: s.time,
        days: s.days,
        date: s.date ? dateOf(s.date) : null,
        ...(exceptId ? { id: { not: exceptId } } : {}),
      },
      select: { id: true },
    })) !== null;
  const exists = () =>
    new AppError(
      409,
      'departure_exists',
      'Таке відправлення вже є: той самий маршрут, зупинка, час і дні',
    );

  app.post('/api/transport/departures', write, async (req, reply) => {
    const body = validate(req).body(transportDepartureInput);
    assertDateNotOld(body.date);
    const { scoped, active } = await begin(req, 'write');
    const extra = checkExtra(await customFieldsOf(scoped, CP), body.extra);
    const row = await withConflictRetry(() =>
      scoped.$transaction(
        async (tx) => {
          const route = await ownRoute(tx, body.routeId, active);
          await ownStop(tx, body.stopId, active);
          if ((await tx.transportDeparture.count()) >= TRANSPORT_LIMITS.departures) {
            throw new AppError(
              409,
              'departure_limit',
              'Забагато відправлень: перевищено ліміт закладу',
            );
          }
          if (await slotTaken(tx, body)) throw exists();
          return tx.transportDeparture.create({
            data: {
              organizationId: '',
              branchId: route.branchId,
              routeId: body.routeId,
              stopId: body.stopId,
              platform: body.platform,
              days: body.days,
              date: body.date ? dateOf(body.date) : null,
              time: body.time,
              arrive: body.arrive,
              status: body.status,
              delayMin: body.delayMin,
              note: body.note,
              translations: (body.translations ?? {}) as Prisma.InputJsonValue,
              extra: extra as Prisma.InputJsonValue,
            },
            select: DEPARTURE,
          });
        },
        { isolationLevel: 'Serializable' },
      ),
    ).catch(stale);
    req.audit = {
      entity: 'transport-departure',
      entityId: row.id,
      details: { routeId: row.routeId, status: row.status },
    };
    return reply.status(201).send(departureOut(row));
  });

  app.patch('/api/transport/departures/:id', write, async (req) => {
    const { id } = validate(req).params(idParam);
    const body = validate(req).body(transportDeparturePatch);
    assertDateNotOld(body.date);
    const { scoped, active, inActive } = await begin(req, 'write');
    const extra = body.extra ? checkExtra(await customFieldsOf(scoped, CP), body.extra) : undefined;
    const row = await withConflictRetry(() =>
      scoped.$transaction(
        async (tx) => {
          const cur = await tx.transportDeparture.findFirst({
            where: { id, ...inActive },
            select: {
              routeId: true,
              stopId: true,
              time: true,
              days: true,
              date: true,
              status: true,
              delayMin: true,
            },
          });
          if (!cur) throw departureGone();
          const data: Prisma.TransportDepartureUncheckedUpdateManyInput = {};
          if (body.routeId !== undefined) {
            const route = await ownRoute(tx, body.routeId, active);
            data.routeId = body.routeId;
            data.branchId = route.branchId;
          }
          if (body.stopId !== undefined) {
            await ownStop(tx, body.stopId, active);
            data.stopId = body.stopId;
          }
          // The rules are checked as the row will be stored: a patch of one field meets the stored others.
          const curDate = cur.date ? dayText(cur.date) : null;
          let days = body.days ?? cur.days;
          let date = body.date === undefined ? curDate : body.date;
          // Giving the weekdays drops the date and the other way round, unless the body names both.
          if (body.days !== undefined && body.days > 0 && body.date === undefined) date = null;
          if (body.date !== undefined && body.date !== null && body.days === undefined) days = 0;
          if (days > 0 === (date !== null)) throw daysOrDate();
          const status = body.status ?? cur.status;
          let delayMin = body.delayMin === undefined ? cur.delayMin : body.delayMin;
          // A status other than `delayed` clears the delay unless the body says otherwise.
          if (
            body.status !== undefined &&
            body.status !== 'delayed' &&
            body.delayMin === undefined
          ) {
            delayMin = null;
          }
          if ((status === 'delayed') !== (delayMin !== null)) throw delayRule();
          const slot = {
            routeId: body.routeId ?? cur.routeId,
            stopId: body.stopId ?? cur.stopId,
            time: body.time ?? cur.time,
            days,
            date,
          };
          if (await slotTaken(tx, slot, id)) throw exists();
          data.days = days;
          data.date = date ? dateOf(date) : null;
          data.status = status;
          data.delayMin = delayMin;
          if (body.time !== undefined) data.time = body.time;
          for (const k of ['platform', 'arrive', 'note'] as const) {
            if (body[k] !== undefined) Object.assign(data, { [k]: body[k] });
          }
          if (body.translations !== undefined) {
            data.translations = body.translations as Prisma.InputJsonValue;
          }
          if (extra !== undefined) data.extra = extra as Prisma.InputJsonValue;
          await tx.transportDeparture.updateMany({ where: { id, ...inActive }, data });
          return tx.transportDeparture.findFirstOrThrow({ where: { id }, select: DEPARTURE });
        },
        { isolationLevel: 'Serializable' },
      ),
    ).catch(stale);
    req.audit = {
      entity: 'transport-departure',
      entityId: id,
      details: { fields: Object.keys(body).sort() },
    };
    return departureOut(row);
  });

  app.delete('/api/transport/departures/:id', write, async (req, reply) => {
    const { id } = validate(req).params(idParam);
    const { scoped, inActive } = await begin(req, 'write');
    const r = await scoped.transportDeparture.deleteMany({ where: { id, ...inActive } });
    if (r.count === 0) throw departureGone();
    req.audit = { entity: 'transport-departure', entityId: id };
    return reply.status(204).send();
  });

  // ---- Import ---------------------------------------------------------------------------------
  const importRoute = {
    bodyLimit: IMPORT_BODY,
    onRequest: guard('admin', 'editor'),
    preHandler: async (req: FastifyRequest) => limit(req),
  };

  app.post('/api/transport/departures/import/preview', importRoute, async (req, reply) => {
    const body = validate(req).body(importBody);
    const { scoped, active } = await begin(req, 'write');
    const report = await runTransportImport(
      scoped,
      body.matrix,
      body.mode as TransportImportMode,
      active,
      false,
      { nowMs: deps.clock() },
    );
    req.audit = {
      entity: 'transport-import',
      action: 'import-preview',
      details: { rows: report.rows, errors: report.errors.length, mode: body.mode },
    };
    reply.header('cache-control', 'no-store');
    return report;
  });

  app.post('/api/transport/departures/import', importRoute, async (req, reply) => {
    const body = validate(req).body(importBody);
    const { scoped, active } = await begin(req, 'write');
    const report = await withConflictRetry(() =>
      scoped.$transaction(
        (tx) =>
          runTransportImport(tx, body.matrix, body.mode as TransportImportMode, active, true, {
            nowMs: deps.clock(),
            expectedRemoved: body.expectedRemoved,
            expectedRemovedChanges: body.expectedRemovedChanges,
            expectedRemovedMarked: body.expectedRemovedMarked,
          }),
        { isolationLevel: 'Serializable', timeout: 60_000 },
      ),
    ).catch(stale);
    req.audit = {
      entity: 'transport-import',
      action: 'import',
      details: {
        rows: report.rows,
        departures: report.departures,
        newRoutes: report.newRoutes.length,
        newStops: report.newStops.length,
        removed: report.removed,
        removedMarked: report.removedMarked,
        removedChanges: report.removedChanges,
        updatedDepartures: report.updatedDepartures,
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
    departureId: true,
    date: true,
    status: true,
    delayMin: true,
    platform: true,
    time: true,
    note: true,
    departure: {
      select: {
        time: true,
        platform: true,
        route: { select: { name: true } },
        stop: { select: { name: true } },
      },
    },
  } as const;
  const changeOut = (c: {
    id: string;
    departureId: string;
    date: Date;
    status: string;
    delayMin: number | null;
    platform: string;
    time: string;
    note: string;
    departure: {
      time: string;
      platform: string;
      route: { name: string };
      stop: { name: string };
    };
  }) => ({
    id: c.id,
    departureId: c.departureId,
    routeName: c.departure.route.name,
    stopName: c.departure.stop.name,
    departureTime: c.departure.time,
    date: dayText(c.date),
    status: c.status,
    delayMin: c.delayMin,
    platform: c.platform,
    time: c.time,
    note: c.note,
  });

  app.get('/api/transport/changes', read, async (req, reply) => {
    const q = validate(req).query(transportChangeQuery);
    const { scoped, inActive } = await begin(req, 'read');
    const rows = await scoped.transportChange.findMany({
      where: {
        ...inActive,
        ...(q.departureId ? { departureId: q.departureId } : {}),
        ...(q.from ? { date: { gte: dateOf(q.from) } } : {}),
      },
      orderBy: [{ date: 'asc' }, { id: 'asc' }],
      take: TRANSPORT_LIMITS.changes + 1,
      select: CHANGE,
    });
    reply.header('cache-control', 'no-store');
    return {
      items: rows.slice(0, TRANSPORT_LIMITS.changes).map(changeOut),
      truncated: rows.length > TRANSPORT_LIMITS.changes,
    };
  });

  // One change per departure and date: a second one replaces the first (an upsert).
  app.post('/api/transport/changes', write, async (req, reply) => {
    const body = validate(req).body(transportChangeInput);
    const { scoped, inActive } = await begin(req, 'write');
    const row = await withConflictRetry(() =>
      scoped.$transaction(
        async (tx) => {
          const dep = await tx.transportDeparture.findFirst({
            where: { id: body.departureId, ...inActive },
            select: { id: true, branchId: true, days: true, date: true },
          });
          if (!dep) throw departureGone();
          const runs = dep.date
            ? dayText(dep.date) === body.date
            : runsOnWeekday(dep.days, weekdayOf(body.date));
          if (!runs) {
            throw new AppError(
              400,
              'departure_not_on_date',
              'У цей день відправлення не курсує',
              field('date', 'not_on_date'),
            );
          }
          const key = { departureId: body.departureId, date: dateOf(body.date) };
          const had = await tx.transportChange.findFirst({ where: key, select: { id: true } });
          if (!had && (await tx.transportChange.count()) >= TRANSPORT_LIMITS.changes) {
            throw new AppError(409, 'change_limit', 'Забагато змін: видаліть старі');
          }
          const data = {
            status: body.status,
            delayMin: body.delayMin,
            platform: body.platform,
            time: body.time,
            note: body.note,
            translations: (body.translations ?? {}) as Prisma.InputJsonValue,
          };
          if (had) {
            await tx.transportChange.updateMany({ where: { id: had.id }, data });
            return {
              created: false,
              row: await tx.transportChange.findFirstOrThrow({
                where: { id: had.id },
                select: CHANGE,
              }),
            };
          }
          const created = await tx.transportChange.create({
            data: { organizationId: '', branchId: dep.branchId, ...key, ...data },
            select: CHANGE,
          });
          return { created: true, row: created };
        },
        { isolationLevel: 'Serializable' },
      ),
    ).catch(stale);
    req.audit = { entity: 'transport-change', entityId: row.row.id, details: { date: body.date } };
    return reply.status(row.created ? 201 : 200).send(changeOut(row.row));
  });

  app.delete('/api/transport/changes/:id', write, async (req, reply) => {
    const { id } = validate(req).params(idParam);
    const { scoped, inActive } = await begin(req, 'write');
    const r = await scoped.transportChange.deleteMany({ where: { id, ...inActive } });
    if (r.count === 0) throw gone('Зміну');
    req.audit = { entity: 'transport-change', entityId: id };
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

  app.get('/api/transport/holidays', read, async (req, reply) => {
    const { scoped, inActive } = await begin(req, 'read');
    const rows = await scoped.transportHoliday.findMany({
      where: inActive,
      orderBy: [{ dateFrom: 'asc' }, { id: 'asc' }],
      take: TRANSPORT_LIMITS.holidays,
      select: HOLIDAY,
    });
    reply.header('cache-control', 'no-store');
    return { items: rows.map(holidayOut) };
  });

  app.post('/api/transport/holidays', write, async (req, reply) => {
    const body = validate(req).body(transportHolidayInput);
    const { scoped, active } = await begin(req, 'write');
    const row = await withConflictRetry(() =>
      scoped.$transaction(
        async (tx) => {
          if ((await tx.transportHoliday.count()) >= TRANSPORT_LIMITS.holidays) {
            throw new AppError(409, 'holiday_limit', 'Забагато особливих днів: видаліть старі');
          }
          return tx.transportHoliday.create({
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
    req.audit = { entity: 'transport-holiday', entityId: row.id };
    return reply.status(201).send(holidayOut(row));
  });

  app.delete('/api/transport/holidays/:id', write, async (req, reply) => {
    const { id } = validate(req).params(idParam);
    const { scoped, inActive } = await begin(req, 'write');
    const r = await scoped.transportHoliday.deleteMany({ where: { id, ...inActive } });
    if (r.count === 0) throw gone('Особливий день');
    req.audit = { entity: 'transport-holiday', entityId: id };
    return reply.status(204).send();
  });

  // ---- Settings -------------------------------------------------------------------------------
  // Old one-date trips, their changes and finished special days are never shown again: "clear the past" removes the
  // ones older than two days (Kyiv) in the active branch. The board only ever needs yesterday and later (P1).
  app.post('/api/transport/cleanup', write, async (req, reply) => {
    const { scoped, inActive } = await begin(req, 'write');
    const before = dateOf(addDays(kyivMoment(deps.clock()).date, -2));
    const out = await scoped.$transaction(async (tx) => {
      const departures = await tx.transportDeparture.deleteMany({
        where: { ...inActive, date: { lt: before } },
      });
      const changes = await tx.transportChange.deleteMany({
        where: { ...inActive, date: { lt: before } },
      });
      const holidays = await tx.transportHoliday.deleteMany({
        where: { ...inActive, dateTo: { lt: before } },
      });
      return { departures: departures.count, changes: changes.count, holidays: holidays.count };
    });
    req.audit = { entity: 'transport-cleanup', action: 'cleanup', details: out };
    reply.header('cache-control', 'no-store');
    return out;
  });

  app.put('/api/transport/settings', write, async (req) => {
    const body = validate(req).body(transportSettingsInput);
    // The settings are one row of the whole operator: a user limited to branches must not change them (ADR 0054).
    if (userBranchLimit(req)) {
      throw new AppError(
        403,
        'branch_forbidden',
        'Параметри табло спільні для всього закладу: їх змінює користувач без обмеження філіями',
      );
    }
    const { scoped } = await begin(req, 'write');
    const save = () =>
      scoped.transportSettings.upsert({
        where: { organizationId: req.auth!.user.organizationId },
        create: { organizationId: '', ...body },
        update: body,
      });
    // Two first saves at once: the loser's insert hits the unique key, and a second try updates.
    await save().catch((e: unknown) => {
      if (isUniqueViolation(e)) return save();
      throw e;
    });
    req.audit = { entity: 'transport-settings', details: { ...body } };
    return body;
  });
}
