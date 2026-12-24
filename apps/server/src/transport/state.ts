// The `transport` block of the player state (ADR 0054). Built for a screen with `template = transport` only; the
// board computes the list from the departures and the corrected clock itself, so the body only depends on the data
// and on the window of dates around the server day (the 10 minute cache lifetime keeps the window fresh).
import {
  addDays,
  kyivMoment,
  TRANSPORT_LIMITS,
  TRANSPORT_PRODUCT,
  TRANSPORT_SETTINGS_DEFAULT,
  transportKindCode,
  transportStatusCode,
  type PlayerTransport,
  type TransportKind,
  type TransportStatus,
} from '@medtablo/shared';
import { resolveSectorPlacement } from '../sectors/placement.js';
import { trOf, type Tr } from '../sectors/translations.js';
import type { PrismaClient } from '../db.js';
import { forOrganization, NOOP_HOOKS } from '../tenant.js';

export interface TransportScope {
  organizationId: string;
  branchId: string | null;
  transportStopId: string | null;
}

const day = (d: Date) => d.toISOString().slice(0, 10);
const midnight = (date: string) => new Date(`${date}T00:00:00Z`);

export async function buildTransportBlock(
  db: PrismaClient,
  scope: TransportScope,
  langs: readonly string[],
  nowMs: number,
): Promise<PlayerTransport | undefined> {
  const scoped = forOrganization(db, scope.organizationId, NOOP_HOOKS);
  // Placement (ADR 0030, 0054): a stop screen follows the branch of its stop, any other screen its own branch.
  const placed = await resolveSectorPlacement(
    scoped,
    TRANSPORT_PRODUCT,
    nowMs,
    scope.branchId,
    scope.transportStopId
      ? () =>
          scoped.transportStop.findFirst({
            where: { id: scope.transportStopId! },
            select: { id: true, branchId: true },
          })
      : null,
  );
  if (!placed) return undefined;
  const { inBranch, own } = placed;
  const today = kyivMoment(nowMs).date;
  const from = midnight(addDays(today, -TRANSPORT_LIMITS.changesBackDays));
  const to = midnight(addDays(today, TRANSPORT_LIMITS.changesAheadDays));
  const stopId = scope.transportStopId;
  // A stop screen whose stop is gone (or of a branch outside the tariff) shows no departures at all.
  const missing = stopId !== null && own === null;

  // The board needs yesterday (a delay carries a trip over midnight) up to the end of the longest horizon (24 h):
  // a one-date trip outside that window is never sent (P1). When more than the board limit remain, the nearest ones
  // to the time of day come first and wrap round midnight, so the evening trips of a big station are not the ones
  // that are cut (P2).
  const dateWindow = {
    AND: [
      {
        OR: [
          { date: null },
          { date: { gte: midnight(addDays(today, -1)), lte: midnight(addDays(today, 2)) } },
        ],
      },
    ],
  };
  const hhmm = (() => {
    const m = kyivMoment(nowMs).minutes;
    return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  })();
  const DEP = {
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
  } as const;
  async function loadDepartures() {
    const base = { ...inBranch, ...(stopId !== null ? { stopId } : {}), ...dateWindow };
    const limit = TRANSPORT_LIMITS.boardDepartures;
    const order = [{ time: 'asc' as const }, { id: 'asc' as const }];
    const ahead = await scoped.transportDeparture.findMany({
      where: { ...base, time: { gte: hhmm } },
      orderBy: order,
      take: limit,
      select: DEP,
    });
    const wrapped =
      ahead.length < limit
        ? await scoped.transportDeparture.findMany({
            where: { ...base, time: { lt: hhmm } },
            orderBy: order,
            take: limit - ahead.length + 1,
            select: DEP,
          })
        : [];
    const rows = [...ahead, ...wrapped];
    return { rows: rows.slice(0, limit), cut: rows.length > limit || ahead.length >= limit };
  }

  const [settings, stops, holidays, loaded] = await Promise.all([
    scoped.transportSettings.findFirst({
      select: { pageSize: true, soonMin: true, horizonHours: true, groupBy: true },
    }),
    // A stop screen gets its own stop alone (never the names of the other stops of the operator).
    scoped.transportStop.findMany({
      where: { ...inBranch, ...(stopId !== null ? { id: stopId } : {}) },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      take: TRANSPORT_LIMITS.stops,
      select: { id: true, name: true, translations: true },
    }),
    scoped.transportHoliday.findMany({
      where: { ...inBranch, dateTo: { gte: from } },
      orderBy: { dateFrom: 'asc' },
      take: TRANSPORT_LIMITS.holidays,
      select: { dateFrom: true, dateTo: true, title: true, translations: true },
    }),
    missing ? Promise.resolve({ rows: [], cut: false }) : loadDepartures(),
  ]);
  const deps = loaded.rows;
  const stopIndex = new Map(stops.map((s, i) => [s.id, i]));
  const kept = deps.filter((d) => stopIndex.has(d.stopId));
  const routeIds = [...new Set(kept.map((d) => d.routeId))];
  const [routes, changes] = await Promise.all([
    routeIds.length
      ? scoped.transportRoute.findMany({
          where: { id: { in: routeIds } },
          orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
          take: TRANSPORT_LIMITS.routes,
          select: {
            id: true,
            name: true,
            carrier: true,
            kind: true,
            destination: true,
            translations: true,
          },
        })
      : Promise.resolve([]),
    kept.length
      ? // By the range of dates (index organizationId + date), not by a list of thousands of ids; the ones of
        // departures that are not on the board are dropped below.
        scoped.transportChange.findMany({
          where: { ...inBranch, date: { gte: from, lte: to } },
          orderBy: [{ date: 'asc' }, { id: 'asc' }],
          take: TRANSPORT_LIMITS.changes,
          select: {
            departureId: true,
            date: true,
            status: true,
            delayMin: true,
            platform: true,
            time: true,
            note: true,
            translations: true,
          },
        })
      : Promise.resolve([]),
  ]);
  const routeIndex = new Map(routes.map((r, i) => [r.id, i]));
  const rows = kept.filter((d) => routeIndex.has(d.routeId));
  const depIndex = new Map(rows.map((d, i) => [d.id, i]));
  const set = { ...TRANSPORT_SETTINGS_DEFAULT, ...(settings ?? {}) };

  const withTr = <T extends object>(o: T, tr: Tr | undefined) => (tr ? { ...o, tr } : o);
  const nonEmpty = (k: string, v: string) => (v === '' ? {} : { [k]: v });
  return {
    own: stopId && own ? (stopIndex.get(own.id) ?? null) : null,
    ps: set.pageSize,
    soon: set.soonMin,
    hz: set.horizonHours,
    ...(set.groupBy === 'platform' ? { g: 1 as const } : {}),
    // The list is cut at the limit of the board: the board says so instead of showing a silently short list.
    ...(loaded.cut ? { cut: true as const } : {}),
    stops: stops.map((s) => withTr({ name: s.name }, trOf(s.translations, langs, ['name']))),
    routes: routes.map((r) => {
      const kind = transportKindCode(r.kind as TransportKind);
      return withTr(
        {
          name: r.name,
          ...nonEmpty('c', r.carrier),
          ...(kind > 0 ? { k: kind } : {}),
          ...nonEmpty('d', r.destination),
        },
        trOf(r.translations, langs, ['name', 'carrier', 'destination']),
      );
    }),
    deps: rows.map((d) => {
      const code = transportStatusCode(d.status as TransportStatus);
      return withTr(
        {
          r: routeIndex.get(d.routeId)!,
          s: stopIndex.get(d.stopId)!,
          ...nonEmpty('p', d.platform),
          ...(d.days > 0 ? { w: d.days } : {}),
          ...(d.date ? { t: day(d.date) } : {}),
          f: d.time,
          ...nonEmpty('a', d.arrive),
          ...(code > 0 ? { c: code } : {}),
          ...(d.delayMin !== null ? { m: d.delayMin } : {}),
          ...nonEmpty('o', d.note),
        },
        trOf(d.translations, langs, ['note']),
      );
    }),
    changes: changes
      .filter((c) => depIndex.has(c.departureId))
      .map((c) => {
        const code = transportStatusCode(c.status as TransportStatus);
        return withTr(
          {
            i: depIndex.get(c.departureId)!,
            date: day(c.date),
            ...(code > 0 ? { c: code } : {}),
            ...(c.delayMin !== null ? { m: c.delayMin } : {}),
            ...nonEmpty('p', c.platform),
            ...nonEmpty('f', c.time),
            ...nonEmpty('o', c.note),
          },
          trOf(c.translations, langs, ['note']),
        );
      }),
    holidays: holidays.map((h) =>
      withTr(
        { from: day(h.dateFrom), to: day(h.dateTo), title: h.title },
        trOf(h.translations, langs, ['title']),
      ),
    ),
  };
}
