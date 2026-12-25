// API of the product `education` (ADR 0051). Shapes are checked on arrival like every other call of the cabinet.
import { customFieldSchema } from '@medtablo/shared';
import { z } from 'zod';
import { request } from './client.js';

const translations = z.record(z.string(), z.record(z.string(), z.string())).catch({});
export const groupSchema = z.object({
  id: z.string(),
  name: z.string(),
  sortOrder: z.number().int(),
  translations,
});
export type EduGroup = z.infer<typeof groupSchema>;
export const bellSchema = z.object({
  number: z.number().int(),
  startTime: z.string(),
  endTime: z.string(),
});
export type EduBell = z.infer<typeof bellSchema>;
export type EduCustomField = z.output<typeof customFieldSchema>;
export const overviewSchema = z.object({
  groups: z.array(groupSchema),
  bells: z.array(bellSchema),
  settings: z.object({
    swapParity: z.boolean(),
    mode: z.enum(['school', 'higher']).catch('school'),
  }),
  /** The corpus (branch) the cabinet writes to now: the name an import and an export use. */
  corpusName: z.string().catch(''),
  /** Pairs that take several bells: the question of a switch back to a school names them. */
  multiBellLessons: z.number().catch(0),
  customFields: z.array(customFieldSchema),
  limits: z.object({ lessons: z.number(), groups: z.number(), importRows: z.number() }),
});
export type EduOverview = z.infer<typeof overviewSchema>;
export const lessonSchema = z.object({
  id: z.string(),
  groupId: z.string(),
  groupName: z.string(),
  weekday: z.number().int(),
  lessonNumber: z.number().int(),
  span: z.number().int().catch(1),
  subject: z.string(),
  teacher: z.string(),
  room: z.string(),
  week: z.enum(['all', 'odd', 'even']),
  extra: z.record(z.string(), z.unknown()).catch({}),
});
export type EduLesson = z.infer<typeof lessonSchema>;
const substitutionSchema = z.object({
  id: z.string(),
  groupId: z.string(),
  groupName: z.string(),
  date: z.string(),
  lessonNumber: z.number().int(),
  cancelled: z.boolean(),
  subject: z.string(),
  teacher: z.string(),
  room: z.string(),
  note: z.string(),
});
export type EduSubstitution = z.infer<typeof substitutionSchema>;
const holidaySchema = z.object({
  id: z.string(),
  dateFrom: z.string(),
  dateTo: z.string(),
  title: z.string(),
});
export type EduHoliday = z.infer<typeof holidaySchema>;
export const importReportSchema = z.object({
  ok: z.boolean(),
  rows: z.number(),
  lessons: z.number(),
  newGroups: z.array(z.string()),
  groups: z.number(),
  removed: z.number(),
  duplicates: z.number(),
  errors: z.array(z.object({ row: z.number(), key: z.string().nullable(), code: z.string() })),
  truncated: z.boolean(),
});
export type EduImportReport = z.infer<typeof importReportSchema>;

const E = '/api/education';
const id = encodeURIComponent;
const items = <T extends z.ZodType>(s: T) =>
  z.object({ items: z.array(s), truncated: z.boolean().catch(false) });

export const getOverview = (signal?: AbortSignal) =>
  request('GET', `${E}/overview`, { schema: overviewSchema, ...(signal ? { signal } : {}) });
export const createGroup = (name: string) =>
  request('POST', `${E}/groups`, { body: { name }, schema: groupSchema });
export const renameGroup = (groupId: string, name: string) =>
  request('PATCH', `${E}/groups/${id(groupId)}`, { body: { name }, schema: groupSchema });
export const deleteGroup = (groupId: string) => request('DELETE', `${E}/groups/${id(groupId)}`);
const bellsSavedSchema = z.object({ orphanLessons: z.number().catch(0) });
/** The answer says how many lessons and pairs stand on a bell that is no longer in the table. */
export const saveBells = (bells: EduBell[]) =>
  request('PUT', `${E}/bells`, { body: { bells }, schema: bellsSavedSchema });
export const saveSettings = (body: {
  swapParity?: boolean;
  mode?: 'school' | 'higher';
  confirmMode?: true;
}) => request('PUT', `${E}/settings`, { body });
export const listLessons = (groupId?: string, signal?: AbortSignal) =>
  request('GET', `${E}/lessons${groupId ? `?groupId=${id(groupId)}` : ''}`, {
    schema: items(lessonSchema),
    ...(signal ? { signal } : {}),
  });
export interface LessonBody {
  groupId: string;
  weekday: number;
  lessonNumber: number;
  span?: number;
  subject: string;
  teacher: string;
  room: string;
  week: 'all' | 'odd' | 'even';
  extra?: Record<string, string>;
}
export const createLesson = (body: LessonBody) =>
  request('POST', `${E}/lessons`, { body, schema: lessonSchema });
export const deleteLesson = (lessonId: string) => request('DELETE', `${E}/lessons/${id(lessonId)}`);
export const importLessons = (
  matrix: unknown[][],
  mode: 'replace' | 'add',
  preview: boolean,
  /** The number the preview showed; a replace is written only against it. */
  expectedRemoved?: number,
) =>
  request('POST', `${E}/lessons/import${preview ? '/preview' : ''}`, {
    body: { matrix, mode, ...(expectedRemoved !== undefined ? { expectedRemoved } : {}) },
    schema: importReportSchema,
  });
export const listSubstitutions = (from: string) =>
  request('GET', `${E}/substitutions?from=${id(from)}`, { schema: items(substitutionSchema) });
export interface SubstitutionBody {
  groupId: string;
  date: string;
  lessonNumber: number;
  cancelled: boolean;
  subject: string;
  teacher: string;
  room: string;
  note: string;
}
export const saveSubstitution = (body: SubstitutionBody) =>
  request('POST', `${E}/substitutions`, { body, schema: substitutionSchema });
export const deleteSubstitution = (subId: string) =>
  request('DELETE', `${E}/substitutions/${id(subId)}`);
export const listHolidays = () =>
  request('GET', `${E}/holidays`, { schema: items(holidaySchema) }).then((r) => r.items);
export const createHoliday = (body: { dateFrom: string; dateTo: string; title: string }) =>
  request('POST', `${E}/holidays`, { body, schema: holidaySchema });
export const deleteHoliday = (holidayId: string) =>
  request('DELETE', `${E}/holidays/${id(holidayId)}`);
export const saveCustomFields = (fields: EduCustomField[], confirmWarnings: boolean) =>
  request('PUT', '/api/field-schemas/education/custom-fields', {
    body: { fields, confirmWarnings },
  });
