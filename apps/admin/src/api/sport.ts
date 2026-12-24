// API of the product `sport` (ADR 0052). Shapes are checked on arrival like every other call of the cabinet.
import { customFieldSchema } from '@medtablo/shared';
import { z } from 'zod';
import { request } from './client.js';

const translations = z.record(z.string(), z.record(z.string(), z.string())).catch({});
export type SportCustomField = z.output<typeof customFieldSchema>;
export const venueSchema = z.object({
  id: z.string(),
  name: z.string(),
  capacity: z.number().int().nullable(),
  sortOrder: z.number().int(),
  translations,
});
export type SportVenue = z.infer<typeof venueSchema>;
export const sectionSchema = z.object({
  id: z.string(),
  name: z.string(),
  ageMin: z.number().int().nullable(),
  ageMax: z.number().int().nullable(),
  level: z.string(),
  sortOrder: z.number().int(),
  translations,
});
export type SportSection = z.infer<typeof sectionSchema>;
export const overviewSchema = z.object({
  venues: z.array(venueSchema),
  sections: z.array(sectionSchema),
  settings: z.object({ swapParity: z.boolean() }),
  customFields: z.array(customFieldSchema),
  limits: z.object({
    sessions: z.number(),
    venues: z.number(),
    sections: z.number(),
    importRows: z.number(),
  }),
});
export type SportOverview = z.infer<typeof overviewSchema>;
export const sessionSchema = z.object({
  id: z.string(),
  sectionId: z.string(),
  sectionName: z.string(),
  ageMin: z.number().int().nullable(),
  ageMax: z.number().int().nullable(),
  level: z.string(),
  venueId: z.string(),
  venueName: z.string(),
  weekday: z.number().int(),
  startTime: z.string(),
  endTime: z.string(),
  coach: z.string(),
  week: z.enum(['all', 'odd', 'even']),
  note: z.string(),
  extra: z.record(z.string(), z.unknown()).catch({}),
});
export type SportSession = z.infer<typeof sessionSchema>;
export const changeSchema = z.object({
  id: z.string(),
  sessionId: z.string(),
  sectionName: z.string(),
  sessionVenueName: z.string(),
  sessionStartTime: z.string(),
  sessionEndTime: z.string(),
  date: z.string(),
  cancelled: z.boolean(),
  venueId: z.string().nullable(),
  venueName: z.string().nullable(),
  coach: z.string(),
  startTime: z.string(),
  endTime: z.string(),
  note: z.string(),
});
export type SportChange = z.infer<typeof changeSchema>;
const holidaySchema = z.object({
  id: z.string(),
  dateFrom: z.string(),
  dateTo: z.string(),
  title: z.string(),
});
export const importReportSchema = z.object({
  ok: z.boolean(),
  rows: z.number(),
  sessions: z.number(),
  newSections: z.array(z.string()),
  newVenues: z.array(z.string()),
  sections: z.number(),
  venues: z.number(),
  updatedSections: z.number(),
  removed: z.number(),
  removedChanges: z.number().catch(0),
  duplicates: z.number(),
  errors: z.array(z.object({ row: z.number(), key: z.string().nullable(), code: z.string() })),
  truncated: z.boolean(),
});
export type SportImportReport = z.infer<typeof importReportSchema>;

const P = '/api/sport';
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
export interface SectionBody {
  name: string;
  ageMin: number | null;
  ageMax: number | null;
  level: string;
}
export const createSection = (body: SectionBody) =>
  request('POST', `${P}/sections`, { body, schema: sectionSchema });
export const updateSection = (sectionId: string, body: SectionBody) =>
  request('PATCH', `${P}/sections/${id(sectionId)}`, { body, schema: sectionSchema });
export const deleteSection = (sectionId: string) =>
  request('DELETE', `${P}/sections/${id(sectionId)}`);
export const saveSettings = (swapParity: boolean) =>
  request('PUT', `${P}/settings`, { body: { swapParity } });
export const listSessions = (
  filter: { sectionId?: string; venueId?: string },
  signal?: AbortSignal,
) => {
  const q = new URLSearchParams(
    Object.entries(filter).filter((e): e is [string, string] => e[1] !== undefined && e[1] !== ''),
  ).toString();
  return request('GET', `${P}/sessions${q ? `?${q}` : ''}`, {
    schema: items(sessionSchema),
    ...(signal ? { signal } : {}),
  });
};
export interface SessionBody {
  sectionId: string;
  venueId: string;
  weekday: number;
  startTime: string;
  endTime: string;
  coach: string;
  week: 'all' | 'odd' | 'even';
  note: string;
  extra?: Record<string, string>;
}
export const createSession = (body: SessionBody) =>
  request('POST', `${P}/sessions`, { body, schema: sessionSchema });
export const deleteSession = (sessionId: string) =>
  request('DELETE', `${P}/sessions/${id(sessionId)}`);
export const importSessions = (
  matrix: unknown[][],
  mode: 'replace' | 'add',
  preview: boolean,
  /** What the user confirmed after the preview: the server refuses a replace that would remove other numbers. */
  expected?: { removed: number; removedChanges: number },
) =>
  request('POST', `${P}/sessions/import${preview ? '/preview' : ''}`, {
    body: {
      matrix,
      mode,
      ...(expected
        ? { expectedRemoved: expected.removed, expectedRemovedChanges: expected.removedChanges }
        : {}),
    },
    schema: importReportSchema,
  });
export const listChanges = (from: string) =>
  request('GET', `${P}/changes?from=${id(from)}`, { schema: items(changeSchema) });
export interface ChangeBody {
  sessionId: string;
  date: string;
  cancelled: boolean;
  venueId: string | null;
  coach: string;
  startTime: string;
  endTime: string;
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
export const saveCustomFields = (fields: SportCustomField[], confirmWarnings: boolean) =>
  request('PUT', '/api/field-schemas/sport/custom-fields', { body: { fields, confirmWarnings } });
