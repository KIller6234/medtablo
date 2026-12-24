// API of the product `culture` (ADR 0053). Shapes are checked on arrival like every other call of the cabinet.
import { SHOW_STATUSES, customFieldSchema } from '@medtablo/shared';
import { z } from 'zod';
import { request } from './client.js';

const translations = z.record(z.string(), z.record(z.string(), z.string())).catch({});
export type CultureCustomField = z.output<typeof customFieldSchema>;
export const venueSchema = z.object({
  id: z.string(),
  name: z.string(),
  capacity: z.number().int().nullable(),
  sortOrder: z.number().int(),
  translations,
});
export type CultureVenue = z.infer<typeof venueSchema>;
export const eventSchema = z.object({
  id: z.string(),
  title: z.string(),
  kind: z.string(),
  ageLimit: z.string(),
  durationMin: z.number().int().nullable(),
  description: z.string(),
  sortOrder: z.number().int(),
  translations,
});
export type CultureEvent = z.infer<typeof eventSchema>;
export const overviewSchema = z.object({
  venues: z.array(venueSchema),
  events: z.array(eventSchema),
  settings: z.object({ horizonDays: z.number().int() }),
  customFields: z.array(customFieldSchema),
  limits: z.object({
    shows: z.number(),
    venues: z.number(),
    events: z.number(),
    importRows: z.number(),
  }),
});
export type CultureOverview = z.infer<typeof overviewSchema>;
export const statusSchema = z.enum(SHOW_STATUSES);
export const showSchema = z.object({
  id: z.string(),
  eventId: z.string(),
  eventTitle: z.string(),
  kind: z.string(),
  ageLimit: z.string(),
  durationMin: z.number().int().nullable(),
  venueId: z.string(),
  venueName: z.string(),
  date: z.string(),
  startTime: z.string(),
  endTime: z.string(),
  price: z.string(),
  status: statusSchema,
  note: z.string(),
  extra: z.record(z.string(), z.unknown()).catch({}),
});
export type CultureShow = z.infer<typeof showSchema>;
const holidaySchema = z.object({
  id: z.string(),
  dateFrom: z.string(),
  dateTo: z.string(),
  title: z.string(),
});
export const importReportSchema = z.object({
  ok: z.boolean(),
  rows: z.number(),
  shows: z.number(),
  newEvents: z.array(z.string()),
  newVenues: z.array(z.string()),
  events: z.number(),
  venues: z.number(),
  updatedEvents: z.number(),
  updatedShows: z.number().catch(0),
  updatedMarked: z.number().catch(0),
  removedFrom: z.string().nullable().catch(null),
  removedTo: z.string().nullable().catch(null),
  removedEvents: z.array(z.string()).catch([]),
  removed: z.number(),
  removedMarked: z.number().catch(0),
  duplicates: z.number(),
  errors: z.array(z.object({ row: z.number(), key: z.string().nullable(), code: z.string() })),
  truncated: z.boolean(),
});
export type CultureImportReport = z.infer<typeof importReportSchema>;

const P = '/api/culture';
const id = encodeURIComponent;
const items = <T extends z.ZodType>(s: T) =>
  z.object({ items: z.array(s), truncated: z.boolean().catch(false) });

export const getOverview = (signal?: AbortSignal) =>
  request('GET', `${P}/overview`, { schema: overviewSchema, ...(signal ? { signal } : {}) });
export interface VenueBody {
  name: string;
  capacity: number | null;
}
export const createVenue = (body: VenueBody) =>
  request('POST', `${P}/venues`, { body, schema: venueSchema });
export const updateVenue = (venueId: string, body: VenueBody) =>
  request('PATCH', `${P}/venues/${id(venueId)}`, { body, schema: venueSchema });
export const deleteVenue = (venueId: string) => request('DELETE', `${P}/venues/${id(venueId)}`);
export interface EventBody {
  title: string;
  kind: string;
  ageLimit: string;
  durationMin: number | null;
  description: string;
}
export const createEvent = (body: EventBody) =>
  request('POST', `${P}/events`, { body, schema: eventSchema });
export const updateEvent = (eventId: string, body: EventBody) =>
  request('PATCH', `${P}/events/${id(eventId)}`, { body, schema: eventSchema });
export const deleteEvent = (eventId: string) => request('DELETE', `${P}/events/${id(eventId)}`);
export const saveSettings = (horizonDays: number) =>
  request('PUT', `${P}/settings`, { body: { horizonDays } });
export interface ShowFilter {
  eventId?: string;
  venueId?: string;
  from?: string;
  to?: string;
}
export const listShows = (filter: ShowFilter, signal?: AbortSignal) => {
  const q = new URLSearchParams(
    Object.entries(filter).filter((e): e is [string, string] => e[1] !== undefined && e[1] !== ''),
  ).toString();
  return request('GET', `${P}/shows${q ? `?${q}` : ''}`, {
    schema: items(showSchema),
    ...(signal ? { signal } : {}),
  });
};
export interface ShowBody {
  eventId: string;
  venueId: string;
  date: string;
  startTime: string;
  endTime: string;
  price: string;
  status: z.infer<typeof statusSchema>;
  note: string;
  extra?: Record<string, string>;
}
export const createShow = (body: ShowBody) =>
  request('POST', `${P}/shows`, { body, schema: showSchema });
export const updateShow = (showId: string, body: Partial<ShowBody>) =>
  request('PATCH', `${P}/shows/${id(showId)}`, { body, schema: showSchema });
export const deleteShow = (showId: string) => request('DELETE', `${P}/shows/${id(showId)}`);
export const importShows = (
  matrix: unknown[][],
  mode: 'replace' | 'add',
  preview: boolean,
  /** The removals the user confirmed after the preview: the server refuses a write that would remove another number. */
  expectedRemoved?: number,
) =>
  request('POST', `${P}/shows/import${preview ? '/preview' : ''}`, {
    body: { matrix, mode, ...(expectedRemoved !== undefined ? { expectedRemoved } : {}) },
    schema: importReportSchema,
  });
export const listHolidays = () =>
  request('GET', `${P}/holidays`, { schema: items(holidaySchema) }).then((r) => r.items);
export const createHoliday = (body: { dateFrom: string; dateTo: string; title: string }) =>
  request('POST', `${P}/holidays`, { body, schema: holidaySchema });
export const deleteHoliday = (holidayId: string) =>
  request('DELETE', `${P}/holidays/${id(holidayId)}`);
export const saveCustomFields = (fields: CultureCustomField[], confirmWarnings: boolean) =>
  request('PUT', '/api/field-schemas/culture/custom-fields', { body: { fields, confirmWarnings } });
