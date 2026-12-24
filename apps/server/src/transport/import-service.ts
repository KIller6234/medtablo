// The import of the departures (ADR 0054, ADR 0004): the browser sends the parsed matrix; the server checks every
// row against the departure schema of the core, maps the route and stop names and writes everything in ONE
// serializable transaction or nothing (a bad row is reported by number and nothing is written).
import {
  TRANSPORT_LIMITS,
  addDays,
  kyivMoment,
  TRANSPORT_PRODUCT,
  parseDepartureMatrix,
  type DepartureImportRow,
  type TransportIssue,
  type TransportKind,
  type TransportStatus,
} from '@medtablo/shared';
import type { tenantDb } from '../auth/index.js';
import type { Prisma } from '../generated/prisma/client.js';
import { customFieldsOf } from '../sectors/custom-fields.js';
import { AppError } from '../http-errors.js';
import { inBranch, type ActiveBranch } from '../switcher/active-branch.js';

type Db = Pick<
  ReturnType<typeof tenantDb>,
  'transportRoute' | 'transportStop' | 'transportDeparture' | 'transportChange' | 'customField'
>;
export type TransportImportMode = 'replace' | 'add';

export interface TransportImportReport {
  ok: boolean;
  rows: number;
  /** Departures the file leaves in the timetable: new ones plus kept ones. */
  departures: number;
  newRoutes: string[];
  newStops: string[];
  routes: number;
  stops: number;
  updatedRoutes: number;
  /** Stored departures the file changes (platform, arrival, note, status, own field), and those that carry a status or a note. */
  updatedDepartures: number;
  updatedMarked: number;
  /** Routes a replace works on (at most 20 names), for the confirmation of the cabinet. */
  removedRoutes: string[];
  /** Departures deleted by a replace (one that stays, with its status, is not counted). */
  removed: number;
  /** Of them, those that carry a status other than `scheduled` or a note set in the cabinet. */
  removedMarked: number;
  /** Changes of a date that go with the deleted departures (they are lost with them). */
  removedChanges: number;
  /** Rows repeated in the file or, with `add`, already in the timetable (skipped). */
  duplicates: number;
  errors: TransportIssue[];
  truncated: boolean;
}

/** Two rows that agree on everything are one departure (a row typed twice). */
const rowKey = (r: DepartureImportRow) =>
  [
    r.route.toLowerCase(),
    r.stop.toLowerCase(),
    r.platform,
    r.days,
    r.date ?? '',
    r.time,
    r.arrive,
    r.status ?? '',
    r.delayMin ?? '',
    r.note,
    JSON.stringify(r.extra),
  ].join('\u0000');
const slotOf = (route: string, stop: string, time: string, days: number, date: string) =>
  [route, stop, time, days, date].join('\u0000');

interface RouteFacts {
  name: string;
  carrier: string;
  kind: TransportKind | null;
  destination: string;
}

const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : '');
const marked = (d: { status: string; note: string }) => d.status !== 'scheduled' || d.note !== '';

/** Plans (and with `write` performs) an import inside the caller's transaction. */
export async function runTransportImport(
  tx: Db,
  matrix: readonly (readonly unknown[])[],
  mode: TransportImportMode,
  active: ActiveBranch,
  write: boolean,
  opts: {
    nowMs?: number;
    expectedRemoved?: number | undefined;
    expectedRemovedChanges?: number | undefined;
    expectedRemovedMarked?: number | undefined;
  } = {},
): Promise<TransportImportReport> {
  const custom = await customFieldsOf(tx, TRANSPORT_PRODUCT);
  const parsed = parseDepartureMatrix(custom, matrix);
  const report: TransportImportReport = {
    ok: false,
    rows: parsed.rowCount,
    departures: 0,
    newRoutes: [],
    newStops: [],
    routes: 0,
    stops: 0,
    updatedRoutes: 0,
    updatedDepartures: 0,
    updatedMarked: 0,
    removedRoutes: [],
    removed: 0,
    removedMarked: 0,
    removedChanges: 0,
    duplicates: 0,
    errors: [...parsed.errors],
    truncated: parsed.truncated,
  };
  if (report.errors.length > 0) return report;
  if (parsed.departures.length === 0) {
    report.errors.push({ row: 0, key: null, code: 'empty_file' });
    return report;
  }
  const bad = (row: number, k: string, code: string) => {
    if (report.errors.length < 100) report.errors.push({ row, key: k, code });
  };
  const fail = () => {
    report.errors.sort((a, b) => a.row - b.row);
    return report;
  };
  // A one-date row long gone is a typo in the year, not a timetable: the file is refused whole. (Weekly rows
  // have no date and are never "old".)
  // "Today" is the Kyiv date, as everywhere else on the board.
  const oldest = addDays(
    kyivMoment(opts.nowMs ?? Date.now()).date,
    -TRANSPORT_LIMITS.importPastDays,
  );
  for (const r of parsed.departures) {
    if (r.date !== null && r.date < oldest) bad(r.row, 'date', 'date_too_old');
  }
  if (report.errors.length > 0) return fail();

  // Names are unique in the whole organization (case-insensitive), so all of them are looked at.
  const [routeRows, stopRows] = await Promise.all([
    tx.transportRoute.findMany({
      select: {
        id: true,
        name: true,
        branchId: true,
        carrier: true,
        kind: true,
        destination: true,
      },
      take: TRANSPORT_LIMITS.routes + 1,
    }),
    tx.transportStop.findMany({
      select: { id: true, name: true, branchId: true },
      take: TRANSPORT_LIMITS.stops + 1,
    }),
  ]);
  const routeBy = new Map(routeRows.map((r) => [r.name.toLowerCase(), r]));
  const stopBy = new Map(stopRows.map((s) => [s.name.toLowerCase(), s]));
  const routes = new Map<string, RouteFacts>();
  const stops = new Map<string, string>();
  for (const r of parsed.departures) {
    const rk = r.route.toLowerCase();
    const sk = r.stop.toLowerCase();
    const route = routeBy.get(rk);
    if (route && !inBranch(active, route.branchId)) bad(r.row, 'route', 'route_other_branch');
    const stop = stopBy.get(sk);
    if (stop && !inBranch(active, stop.branchId)) bad(r.row, 'stop', 'stop_other_branch');
    if (!stops.has(sk)) stops.set(sk, r.stop);
    const f = routes.get(rk);
    if (f) {
      f.carrier ||= r.carrier;
      f.kind ??= r.kind;
      f.destination ||= r.destination;
    } else {
      routes.set(rk, {
        name: r.route,
        carrier: r.carrier,
        kind: r.kind,
        destination: r.destination,
      });
    }
  }
  if (report.errors.length > 0) return fail();
  const newRoutes = [...routes].filter(([k]) => !routeBy.has(k));
  const newStops = [...stops].filter(([k]) => !stopBy.has(k));
  if (routeRows.length + newRoutes.length > TRANSPORT_LIMITS.routes) {
    throw new AppError(409, 'route_limit', 'Забагато маршрутів: перевищено ліміт закладу');
  }
  if (stopRows.length + newStops.length > TRANSPORT_LIMITS.stops) {
    throw new AppError(409, 'stop_limit', 'Забагато зупинок: перевищено ліміт закладу');
  }

  const seen = new Set<string>();
  const slotsSeen = new Set<string>();
  const uniqueAll: DepartureImportRow[] = [];
  for (const r of parsed.departures) {
    const k = rowKey(r);
    if (seen.has(k)) {
      report.duplicates++;
      continue;
    }
    seen.add(k);
    // The same slot with different data is a mistake of the file, never a silent "last row wins".
    const sk = slotOf(r.route.toLowerCase(), r.stop.toLowerCase(), r.time, r.days, r.date ?? '');
    if (slotsSeen.has(sk)) bad(r.row, 'time', 'duplicate_slot');
    slotsSeen.add(sk);
    uniqueAll.push(r);
  }
  if (report.errors.length > 0) return fail();
  // An add never rewrites a stored route: only a replace carries the carrier, kind and direction of the file.
  const changed = [...routes].filter(([k, f]) => {
    const e = routeBy.get(k);
    return (
      mode === 'replace' &&
      e &&
      ((f.carrier !== '' && f.carrier !== e.carrier) ||
        (f.kind !== null && f.kind !== e.kind) ||
        (f.destination !== '' && f.destination !== e.destination))
    );
  });
  report.newRoutes = newRoutes.map(([, f]) => f.name);
  report.newStops = newStops.map(([, name]) => name);
  report.routes = routes.size;
  report.stops = stops.size;
  report.updatedRoutes = changed.length;

  // A replace works per route and only on the stops the file names for THAT route: weekly departures of those
  // stops are replaced, one-date departures from the route's own earliest dated row of the file. What is
  // before that, at other stops or on other routes is another timetable and stays.
  const windowOf = new Map<
    string,
    { weekly: Set<string>; dated: Set<string>; from: string | null }
  >();
  for (const r of uniqueAll) {
    const rid = routeBy.get(r.route.toLowerCase())?.id;
    const sid = stopBy.get(r.stop.toLowerCase())?.id;
    if (!rid) continue;
    const w = windowOf.get(rid) ?? {
      weekly: new Set<string>(),
      dated: new Set<string>(),
      from: null,
    };
    if (r.date === null) {
      if (sid) w.weekly.add(sid);
    } else {
      if (sid) w.dated.add(sid);
      if (w.from === null || r.date < w.from) w.from = r.date;
    }
    windowOf.set(rid, w);
  }
  const existing =
    windowOf.size > 0
      ? (
          await tx.transportDeparture.findMany({
            where: { routeId: { in: [...windowOf.keys()] } },
            select: {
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
              extra: true,
            },
            take: TRANSPORT_LIMITS.departures + 1,
          })
        ).filter((e) => {
          const w = windowOf.get(e.routeId);
          if (!w) return false;
          return e.date === null
            ? w.weekly.has(e.stopId)
            : w.from !== null && day(e.date) >= w.from && w.dated.has(e.stopId);
        })
      : [];
  // The slot of a departure: the same route, stop, time and days (or date) is the same departure. A replace keeps
  // the old row (and a status set in the cabinet, and its changes) when the file has it again, an add skips it.
  const oldBySlot = new Map<string, (typeof existing)[number]>();
  for (const e of existing) {
    const sk = slotOf(e.routeId, e.stopId, e.time, e.days, day(e.date));
    if (!oldBySlot.has(sk)) oldBySlot.set(sk, e);
  }
  const keptIds = new Set<string>();
  const toUpdate: {
    id: string;
    platform: string;
    arrive: string;
    note: string;
    extra: Record<string, unknown>;
    status: TransportStatus | null;
    delayMin: number | null;
  }[] = [];
  const unique: DepartureImportRow[] = [];
  for (const r of uniqueAll) {
    const rid = routeBy.get(r.route.toLowerCase())?.id;
    const sid = stopBy.get(r.stop.toLowerCase())?.id;
    const old =
      rid && sid ? oldBySlot.get(slotOf(rid, sid, r.time, r.days, r.date ?? '')) : undefined;
    if (!old || keptIds.has(old.id)) {
      unique.push(r);
    } else if (mode === 'add') {
      report.duplicates++;
    } else {
      keptIds.add(old.id);
      // An empty cell never wipes what the cabinet stored (as with the status).
      const platform = r.platform !== '' ? r.platform : old.platform;
      const arrive = r.arrive !== '' ? r.arrive : old.arrive;
      const note = r.note !== '' ? r.note : old.note;
      const filled = Object.fromEntries(
        Object.entries(r.extra).filter(([, v]) => v !== null && v !== ''),
      );
      const extra = { ...((old.extra ?? {}) as Record<string, unknown>), ...filled };
      const newStatus =
        r.status !== null && (old.status !== r.status || old.delayMin !== r.delayMin);
      if (
        old.platform !== platform ||
        old.arrive !== arrive ||
        old.note !== note ||
        newStatus ||
        JSON.stringify(old.extra ?? {}) !== JSON.stringify(extra)
      ) {
        toUpdate.push({
          id: old.id,
          platform,
          arrive,
          note,
          extra,
          status: r.status,
          delayMin: r.delayMin,
        });
        report.updatedDepartures++;
        if (marked(old)) report.updatedMarked++;
      }
    }
  }
  const stale = mode === 'replace' ? existing.filter((e) => !keptIds.has(e.id)) : [];
  const total = await tx.transportDeparture.count();
  if (total - stale.length + unique.length > TRANSPORT_LIMITS.departures) {
    throw new AppError(409, 'departure_limit', 'Забагато відправлень: перевищено ліміт закладу');
  }
  report.departures = unique.length + keptIds.size;
  report.removed = stale.length;
  report.removedMarked = stale.filter(marked).length;
  if (stale.length > 0) {
    const ids = stale.map((s) => s.id);
    for (let i = 0; i < ids.length; i += 5000) {
      report.removedChanges += await tx.transportChange.count({
        where: { departureId: { in: ids.slice(i, i + 5000) } },
      });
    }
    const names = new Map([...routeBy.values()].map((r) => [r.id, r.name]));
    report.removedRoutes = [...new Set(stale.map((e) => names.get(e.routeId) ?? ''))]
      .filter(Boolean)
      .slice(0, 20);
  }
  report.ok = true;
  if (!write) return report;
  // The cabinet confirmed the plan it saw: a file or a timetable that changed since is a new question, not a write.
  // A replace removes rows: it is written only against the counts the cabinet showed (all three are required).
  if (
    mode === 'replace' &&
    (opts.expectedRemoved !== report.removed ||
      opts.expectedRemovedChanges !== report.removedChanges ||
      opts.expectedRemovedMarked !== report.removedMarked)
  ) {
    throw new AppError(
      409,
      'import_changed',
      'Розклад змінився після перевірки файлу: перевірте файл ще раз',
    );
  }

  const stopIds = new Map(stopRows.map((s) => [s.name.toLowerCase(), s.id]));
  let sOrder =
    (await tx.transportStop.aggregate({ _max: { sortOrder: true } }))._max.sortOrder ?? -1;
  for (const [k, name] of newStops) {
    const s = await tx.transportStop.create({
      // The tenant client sets organizationId again from the session.
      data: { organizationId: '', branchId: active.id, name, sortOrder: ++sOrder },
      select: { id: true },
    });
    stopIds.set(k, s.id);
  }
  const routeIds = new Map(routeRows.map((r) => [r.name.toLowerCase(), r.id]));
  let rOrder =
    (await tx.transportRoute.aggregate({ _max: { sortOrder: true } }))._max.sortOrder ?? -1;
  for (const [k, f] of newRoutes) {
    const r = await tx.transportRoute.create({
      data: {
        organizationId: '',
        branchId: active.id,
        name: f.name,
        carrier: f.carrier,
        kind: f.kind ?? 'bus',
        destination: f.destination,
        sortOrder: ++rOrder,
      },
      select: { id: true },
    });
    routeIds.set(k, r.id);
  }
  for (const [k, f] of changed) {
    await tx.transportRoute.updateMany({
      where: { id: routeIds.get(k)! },
      data: {
        ...(f.carrier !== '' ? { carrier: f.carrier } : {}),
        ...(f.kind !== null ? { kind: f.kind } : {}),
        ...(f.destination !== '' ? { destination: f.destination } : {}),
      },
    });
  }
  if (stale.length > 0) {
    await tx.transportDeparture.deleteMany({ where: { id: { in: stale.map((s) => s.id) } } });
  }
  for (const u of toUpdate) {
    await tx.transportDeparture.updateMany({
      where: { id: u.id },
      data: {
        platform: u.platform,
        arrive: u.arrive,
        note: u.note,
        extra: u.extra as Prisma.InputJsonValue,
        // The status only when the file gives one: an empty cell never undoes a cancellation of the cabinet.
        ...(u.status !== null ? { status: u.status, delayMin: u.delayMin } : {}),
      },
    });
  }
  const data: Prisma.TransportDepartureCreateManyInput[] = unique.map((r) => ({
    organizationId: '',
    branchId: active.id,
    routeId: routeIds.get(r.route.toLowerCase())!,
    stopId: stopIds.get(r.stop.toLowerCase())!,
    platform: r.platform,
    days: r.days,
    date: r.date ? new Date(`${r.date}T00:00:00Z`) : null,
    time: r.time,
    arrive: r.arrive,
    status: r.status ?? 'scheduled',
    delayMin: r.delayMin,
    note: r.note,
    extra: r.extra as Prisma.InputJsonValue,
  }));
  for (let i = 0; i < data.length; i += 1000) {
    await tx.transportDeparture.createMany({ data: data.slice(i, i + 1000) });
  }
  return report;
}
