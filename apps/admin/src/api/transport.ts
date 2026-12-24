// API of the product `transport` (ADR 0054). Shapes are checked on arrival like every other call of the cabinet.
import { TRANSPORT_KINDS, TRANSPORT_STATUSES, customFieldSchema } from '@medtablo/shared';
import { z } from 'zod';
import { request } from './client.js';

const translations = z.record(z.string(), z.record(z.string(), z.string())).catch({});
export type TransportCustomField = z.output<typeof customFieldSchema>;
export const statusSchema = z.enum(TRANSPORT_STATUSES);
export const kindSchema = z.enum(TRANSPORT_KINDS);
export type TransportStatusValue = z.infer<typeof statusSchema>;
export type TransportKindValue = z.infer<typeof kindSchema>;

export const stopSchema = z.object({
  id: z.string(),
  name: z.string(),
  platforms: z.number().int().nullable(),
  sortOrder: z.number().int(),
  translations,
});
export type TransportStop = z.infer<typeof stopSchema>;
export const routeSchema = z.object({
  id: z.string(),
  name: z.string(),
  carrier: z.string(),
  kind: kindSchema,
  destination: z.string(),
  sortOrder: z.number().int(),
  /** How many departures the route has: the confirmation of a delete names them. */
  departures: z.number().int().catch(0),
  translations,
});
export type TransportRoute = z.infer<typeof routeSchema>;
export const settingsSchema = z.object({
  pageSize: z.number().int(),
  soonMin: z.number().int(),
  horizonHours: z.number().int(),
  groupBy: z.enum(['time', 'platform']),
});
export type TransportSettingsValue = z.infer<typeof settingsSchema>;
export const overviewSchema = z.object({
  stops: z.array(stopSchema),
  routes: z.array(routeSchema),
  settings: settingsSchema,
  customFields: z.array(customFieldSchema),
  limits: z.object({
    departures: z.number(),
    stops: z.number(),
    routes: z.number(),
    importRows: z.number(),
  }),
});
export type TransportOverview = z.infer<typeof overviewSchema>;

export const departureSchema = z.object({
  id: z.string(),
  routeId: z.string(),
  routeName: z.string(),
  carrier: z.string(),
  kind: kindSchema,
  destination: z.string(),
  stopId: z.string(),
  stopName: z.string(),
  platform: z.string(),
  days: z.number().int(),
  date: z.string().nullable(),
  time: z.string(),
  arrive: z.string(),
  status: statusSchema,
  delayMin: z.number().int().nullable(),
  note: z.string(),
  extra: z.record(z.string(), z.unknown()).catch({}),
});
export type TransportDeparture = z.infer<typeof departureSchema>;
export const changeSchema = z.object({
  id: z.string(),
  departureId: z.string(),
  routeName: z.string(),
  stopName: z.string(),
  departureTime: z.string(),
  date: z.string(),
  status: statusSchema,
  delayMin: z.number().int().nullable(),
  platform: z.string(),
  time: z.string(),
  note: z.string(),
});
export type TransportChange = z.infer<typeof changeSchema>;
const holidaySchema = z.object({
  id: z.string(),
  dateFrom: z.string(),
  dateTo: z.string(),
  title: z.string(),
});
export const importReportSchema = z.object({
  ok: z.boolean(),
  rows: z.number(),
  departures: z.number(),
  newRoutes: z.array(z.string()),
  newStops: z.array(z.string()),
  routes: z.number(),
  stops: z.number(),
  updatedRoutes: z.number(),
  updatedDepartures: z.number().catch(0),
  updatedMarked: z.number().catch(0),
  removedRoutes: z.array(z.string()).catch([]),
  removed: z.number(),
  removedMarked: z.number().catch(0),
  removedChanges: z.number().catch(0),
  duplicates: z.number(),
  errors: z.array(z.object({ row: z.number(), key: z.string().nullable(), code: z.string() })),
  truncated: z.boolean(),
});
export type TransportImportReport = z.infer<typeof importReportSchema>;

const P = '/api/transport';
const id = encodeURIComponent;
const items = <T extends z.ZodType>(s: T) =>
  z.object({ items: z.array(s), truncated: z.boolean().catch(false) });

export const getOverview = (signal?: AbortSignal) =>
  request('GET', `${P}/overview`, { schema: overviewSchema, ...(signal ? { signal } : {}) });
export interface StopBody {
  name: string;
  platforms: number | null;
}
export const createStop = (body: StopBody) =>
  request('POST', `${P}/stops`, { body, schema: stopSchema });
export const updateStop = (stopId: string, body: StopBody) =>
  request('PATCH', `${P}/stops/${id(stopId)}`, { body, schema: stopSchema });
export const deleteStop = (stopId: string) => request('DELETE', `${P}/stops/${id(stopId)}`);
export interface RouteBody {
  name: string;
  carrier: string;
  kind: TransportKindValue;
  destination: string;
}
export const createRoute = (body: RouteBody) =>
  request('POST', `${P}/routes`, { body, schema: routeSchema });
export const updateRoute = (routeId: string, body: RouteBody) =>
  request('PATCH', `${P}/routes/${id(routeId)}`, { body, schema: routeSchema });
export const deleteRoute = (routeId: string, expectedDepartures: number) =>
  request('DELETE', `${P}/routes/${id(routeId)}?expectedDepartures=${expectedDepartures}`);
export const saveSettings = (body: TransportSettingsValue) =>
  request('PUT', `${P}/settings`, { body });
export interface DepartureFilter {
  routeId?: string;
  stopId?: string;
}
export const listDepartures = (filter: DepartureFilter, signal?: AbortSignal) => {
  const q = new URLSearchParams(
    Object.entries(filter).filter((e): e is [string, string] => e[1] !== undefined && e[1] !== ''),
  ).toString();
  return request('GET', `${P}/departures${q ? `?${q}` : ''}`, {
    schema: items(departureSchema),
    ...(signal ? { signal } : {}),
  });
};
export interface DepartureBody {
  routeId: string;
  stopId: string;
  platform: string;
  days: number;
  date: string | null;
  time: string;
  arrive: string;
  status: TransportStatusValue;
  delayMin: number | null;
  note: string;
  extra?: Record<string, string>;
}
export const createDeparture = (body: DepartureBody) =>
  request('POST', `${P}/departures`, { body, schema: departureSchema });
export const updateDeparture = (departureId: string, body: Partial<DepartureBody>) =>
  request('PATCH', `${P}/departures/${id(departureId)}`, { body, schema: departureSchema });
export const deleteDeparture = (departureId: string) =>
  request('DELETE', `${P}/departures/${id(departureId)}`);
export const importDepartures = (
  matrix: unknown[][],
  mode: 'replace' | 'add',
  preview: boolean,
  /** What the user confirmed after the preview: the server refuses a write that would remove other numbers. */
  expected?: { removed: number; removedChanges: number; removedMarked: number },
) =>
  request('POST', `${P}/departures/import${preview ? '/preview' : ''}`, {
    body: {
      matrix,
      mode,
      ...(expected
        ? {
            expectedRemoved: expected.removed,
            expectedRemovedChanges: expected.removedChanges,
            expectedRemovedMarked: expected.removedMarked,
          }
        : {}),
    },
    schema: importReportSchema,
  });
export const listChanges = (signal?: AbortSignal) =>
  request('GET', `${P}/changes`, { schema: items(changeSchema), ...(signal ? { signal } : {}) });
export interface ChangeBody {
  departureId: string;
  date: string;
  status: TransportStatusValue;
  delayMin: number | null;
  platform: string;
  time: string;
  note: string;
}
export const saveChange = (body: ChangeBody) =>
  request('POST', `${P}/changes`, { body, schema: changeSchema });
export const deleteChange = (changeId: string) => request('DELETE', `${P}/changes/${id(changeId)}`);
export const listHolidays = () =>
  request('GET', `${P}/holidays`, { schema: items(holidaySchema) }).then((r) => r.items);
export const createHoliday = (body: { dateFrom: string; dateTo: string; title: string }) =>
  request('POST', `${P}/holidays`, { body, schema: holidaySchema });
export const deleteHoliday = (holidayId: string) =>
  request('DELETE', `${P}/holidays/${id(holidayId)}`);
export const saveCustomFields = (fields: TransportCustomField[], confirmWarnings: boolean) =>
  request('PUT', '/api/field-schemas/transport/custom-fields', {
    body: { fields, confirmWarnings },
  });

export const cleanupPast = () =>
  request('POST', `${P}/cleanup`, {
    schema: z.object({ departures: z.number(), changes: z.number(), holidays: z.number() }),
  });
