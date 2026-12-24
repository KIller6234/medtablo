// What a paired transport screen receives in `PlayerState.transport` (ADR 0054): compact, no row ids, no
// organization. Stops, routes and departures are referred to by their index in the arrays.
import { z } from 'zod';
import type { TransportTimetable } from './derive.js';
import {
  TRANSPORT_KINDS,
  TRANSPORT_LIMITS as L,
  TRANSPORT_STATUSES,
  type TransportKind,
  type TransportStatus,
} from './limits.js';

const str = (max: number) => z.string().max(max * 2);
const tr = z.record(z.string().max(16), z.record(z.string().max(16), z.string().max(400)));
const idx = z.number().int().min(0);
const time = z.string().max(5);
const date = z.string().length(10);
const status = z
  .number()
  .int()
  .min(1)
  .max(TRANSPORT_STATUSES.length - 1);

export const playerTransportSchema = z.object({
  /** Index in `stops` of the stop of this screen; null = all stops. */
  own: idx.nullable(),
  /** Rows per page at most, minutes of "soon", hours ahead, and 1 = grouped by platform. */
  ps: z.number().int().min(L.pageMin).max(L.pageMax),
  soon: z.number().int().min(L.soonMin).max(L.soonMax),
  hz: z.number().int().min(L.horizonMin).max(L.horizonMax),
  g: z.literal(1).optional(),
  /** The list of departures was cut at the limit of the board: the board says that not everything is shown. */
  cut: z.literal(true).optional(),
  stops: z.array(z.object({ name: str(L.stopName), tr: tr.optional() })).max(L.stops),
  routes: z
    .array(
      z.object({
        name: str(L.routeName),
        c: str(L.carrier).optional(),
        /** Index in `TRANSPORT_KINDS`; absent = bus. */
        k: z
          .number()
          .int()
          .min(1)
          .max(TRANSPORT_KINDS.length - 1)
          .optional(),
        d: str(L.destination).optional(),
        tr: tr.optional(),
      }),
    )
    .max(L.routes),
  deps: z
    .array(
      z.object({
        r: idx,
        s: idx,
        p: str(L.platform).optional(),
        /** Weekday mask; absent for a one-date departure. */
        w: z.number().int().min(1).max(127).optional(),
        t: date.optional(),
        f: time,
        a: time.optional(),
        c: status.optional(),
        m: z.number().int().min(1).max(L.delayMax).optional(),
        o: str(L.note).optional(),
        tr: tr.optional(),
      }),
    )
    .max(L.boardDepartures),
  changes: z
    .array(
      z.object({
        i: idx,
        date,
        c: status.optional(),
        m: z.number().int().min(1).max(L.delayMax).optional(),
        p: str(L.platform).optional(),
        f: time.optional(),
        o: str(L.note).optional(),
        tr: tr.optional(),
      }),
    )
    .max(L.changes),
  holidays: z
    .array(z.object({ from: date, to: date, title: str(L.title), tr: tr.optional() }))
    .max(L.holidays),
});
export type PlayerTransport = z.infer<typeof playerTransportSchema>;

export const transportStatusCode = (s: TransportStatus): number => TRANSPORT_STATUSES.indexOf(s);
export const transportKindCode = (k: TransportKind): number => TRANSPORT_KINDS.indexOf(k);

/** The `TransportTimetable` of the pure functions; ids of departures, routes and stops are indexes as text. */
export function transportTimetableOf(p: PlayerTransport): TransportTimetable {
  return {
    departures: p.deps.map((d, i) => ({
      id: String(i),
      routeId: String(d.r),
      stopId: String(d.s),
      platform: d.p ?? '',
      days: d.w ?? 0,
      date: d.t ?? null,
      time: d.f,
      arrive: d.a ?? '',
      status: TRANSPORT_STATUSES[d.c ?? 0] ?? 'scheduled',
      delayMin: d.m ?? null,
      note: d.o ?? '',
      ...(d.tr ? { tr: d.tr } : {}),
    })),
    changes: p.changes.map((c) => ({
      departureId: String(c.i),
      date: c.date,
      status: TRANSPORT_STATUSES[c.c ?? 0] ?? 'scheduled',
      delayMin: c.m ?? null,
      platform: c.p ?? '',
      time: c.f ?? '',
      note: c.o ?? '',
      ...(c.tr ? { tr: c.tr } : {}),
    })),
    holidays: p.holidays.map((h) => ({
      dateFrom: h.from,
      dateTo: h.to,
      title: h.title,
      ...(h.tr ? { tr: h.tr } : {}),
    })),
  };
}
