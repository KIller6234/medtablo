// Product `sport` (ADR 0052): bodies of the API and the default field schema of a session. Pure (no Prisma,
// no Node API): the cabinet, the server and the board share it.
import { z } from 'zod';
import { CUSTOM_KEY_RE, fieldSchemaDocSchema, type FieldSchemaDoc } from '../../fields/schema.js';
import {
  hhmm,
  holidayInputOf,
  idText,
  isoDate,
  parityInput,
  text,
  trOf,
} from '../common/schema.js';
import { WEEK_KINDS } from '../common/calendar.js';
import { SPORT_LIMITS as L } from './limits.js';

export { SPORT_LIMITS, SPORT_PRODUCT } from './limits.js';

const weekday = z.number().int().min(1).max(7);
const age = z.number().int().min(0).max(L.ageMax);
const nonEmpty = (v: object) => Object.keys(v).length > 0;

export const sportVenueTr = trOf({ name: L.venueName });
export const sportSectionTr = trOf({ name: L.sectionName, level: L.level });
export const sportSessionTr = trOf({ coach: L.coach, note: L.note });
export const sportChangeTr = trOf({ coach: L.coach, note: L.note });
export const sportHolidayTr = trOf({ title: L.title });

/** Values of own fields (`x_…`) and nothing else; each value is checked by `validateRecord` on the server. */
export const sportExtraSchema = z
  .record(z.string().regex(CUSTOM_KEY_RE), z.union([z.string().max(2000), z.number(), z.null()]))
  .refine((o) => Object.keys(o).length <= L.extraKeys, 'Забагато власних полів');

export const sportVenueInput = z.strictObject({
  name: text(L.venueName, 1),
  capacity: z.number().int().min(1).max(L.capacityMax).nullable().optional(),
  translations: sportVenueTr.optional(),
});
export const sportVenuePatch = sportVenueInput.partial().refine(nonEmpty, 'Немає полів для зміни');

const ageOrder = (v: { ageMin?: number | null | undefined; ageMax?: number | null | undefined }) =>
  v.ageMin == null || v.ageMax == null || v.ageMin <= v.ageMax;
const AGE_MSG = { message: 'Вік «від» більший за «до»', path: ['ageMin'] };
const sectionBase = z.strictObject({
  name: text(L.sectionName, 1),
  ageMin: age.nullable().optional(),
  ageMax: age.nullable().optional(),
  level: text(L.level).default(''),
  translations: sportSectionTr.optional(),
});
export const sportSectionInput = sectionBase.refine(ageOrder, AGE_MSG);
export const sportSectionPatch = sectionBase
  .partial()
  .refine(nonEmpty, 'Немає полів для зміни')
  .refine(ageOrder, AGE_MSG);

const before = { message: 'Початок має бути раніше кінця', path: ['endTime'] };
const sessionBase = {
  sectionId: idText,
  venueId: idText,
  weekday,
  startTime: hhmm,
  endTime: hhmm,
  coach: text(L.coach),
  week: z.enum(WEEK_KINDS),
  note: text(L.note),
  translations: sportSessionTr.optional(),
  extra: sportExtraSchema.optional(),
};
export const sportSessionInput = z
  .strictObject({
    ...sessionBase,
    coach: sessionBase.coach.default(''),
    week: sessionBase.week.default('all'),
    note: sessionBase.note.default(''),
  })
  .refine((v) => v.startTime < v.endTime, before);
export const sportSessionPatch = z
  .strictObject(sessionBase)
  .partial()
  .refine(nonEmpty, 'Немає полів для зміни')
  .refine(
    (v) => v.startTime === undefined || v.endTime === undefined || v.startTime < v.endTime,
    before,
  );

/** One session on one date: a cancellation or an override (`''` = not overridden). */
export const sportChangeInput = z
  .strictObject({
    sessionId: idText,
    date: isoDate,
    cancelled: z.boolean().default(false),
    venueId: idText.nullable().default(null),
    coach: text(L.coach).default(''),
    startTime: z.union([hhmm, z.literal('')]).default(''),
    endTime: z.union([hhmm, z.literal('')]).default(''),
    note: text(L.note).default(''),
    translations: sportChangeTr.optional(),
  })
  .superRefine((v, ctx) => {
    if ((v.startTime === '') !== (v.endTime === '')) {
      ctx.addIssue({ code: 'custom', path: ['endTime'], message: 'Вкажіть і початок, і кінець' });
    } else if (v.startTime !== '' && v.startTime >= v.endTime) {
      ctx.addIssue({ code: 'custom', path: ['endTime'], message: before.message });
    }
    if (!v.cancelled && v.venueId === null && v.coach === '' && v.startTime === '') {
      ctx.addIssue({
        code: 'custom',
        path: ['coach'],
        message: 'Вкажіть, що змінилося, або позначте заняття скасованим',
      });
    }
  });

export const sportHolidayInput = holidayInputOf({ title: L.title, maxDays: L.holidayDays });
export const sportSettingsInput = parityInput;

/** The binding of a screen to the sport board (`null` venue = all venues). */
export const sportScreenBinding = z.strictObject({
  template: z.enum(['medical', 'education', 'sport']),
  sportVenueId: idText.nullable(),
});
export const sportListQuery = z.strictObject({
  sectionId: idText.optional(),
  venueId: idText.optional(),
  from: isoDate.optional(),
});

export type SportVenueInput = z.output<typeof sportVenueInput>;
export type SportSectionInput = z.output<typeof sportSectionInput>;
export type SportSessionInput = z.output<typeof sportSessionInput>;
export type SportChangeInput = z.output<typeof sportChangeInput>;
export type SportHolidayInput = z.output<typeof sportHolidayInput>;

const sel = (rows: readonly (readonly [string, string, string])[]) =>
  rows.map(([value, uk, en]) => ({ value, label: { uk, en } }));
const field = (
  key: string,
  type: 'text' | 'number' | 'select' | 'time',
  uk: string,
  en: string,
  more: Record<string, unknown> = {},
) => ({
  key,
  type,
  label: { uk, en },
  hint: { uk: '', en: '' },
  required: false,
  showOnBoard: true,
  showInTable: true,
  ...more,
});

/**
 * The default schema of a session record (СФ-1): what the Excel template and the import check. The section
 * and the venue are texts (their names as in the cabinet); the last three columns describe the SECTION.
 */
export const SPORT_SESSION_SCHEMA: FieldSchemaDoc = fieldSchemaDocSchema.parse({
  v: 1,
  fields: [
    field('section', 'text', 'Секція', 'Section', {
      required: true,
      maxLength: L.sectionName,
      hint: { uk: 'Назва, як у кабінеті', en: 'The name as in the cabinet' },
    }),
    field('venue', 'text', 'Зал', 'Venue', {
      required: true,
      maxLength: L.venueName,
      hint: { uk: 'Зал, басейн, майданчик', en: 'Hall, pool, pitch' },
    }),
    field('weekday', 'select', 'День тижня', 'Weekday', {
      required: true,
      hint: { uk: 'Пн…Нд', en: 'Mon…Sun' },
      options: sel([
        ['1', 'Понеділок', 'Monday'],
        ['2', 'Вівторок', 'Tuesday'],
        ['3', 'Середа', 'Wednesday'],
        ['4', 'Четвер', 'Thursday'],
        ['5', "П'ятниця", 'Friday'],
        ['6', 'Субота', 'Saturday'],
        ['7', 'Неділя', 'Sunday'],
      ]),
    }),
    field('start', 'time', 'Початок', 'Start', { required: true }),
    field('end', 'time', 'Кінець', 'End', { required: true }),
    field('coach', 'text', 'Тренер', 'Coach', { maxLength: L.coach }),
    field('week', 'select', 'Тиждень', 'Week', {
      showOnBoard: false,
      hint: { uk: 'Щотижня, непарний або парний', en: 'Every week, odd or even' },
      options: sel([
        ['all', 'Щотижня', 'Every week'],
        ['odd', 'Непарний', 'Odd'],
        ['even', 'Парний', 'Even'],
      ]),
    }),
    field('note', 'text', 'Коментар', 'Note', { maxLength: L.note }),
    field('age_from', 'number', 'Вік від', 'Age from', {
      showOnBoard: false,
      min: 0,
      max: L.ageMax,
      decimals: 0,
      hint: { uk: 'Для секції', en: 'For the section' },
    }),
    field('age_to', 'number', 'Вік до', 'Age to', {
      showOnBoard: false,
      min: 0,
      max: L.ageMax,
      decimals: 0,
      hint: { uk: 'Для секції', en: 'For the section' },
    }),
    field('level', 'text', 'Рівень', 'Level', {
      showOnBoard: false,
      maxLength: L.level,
      hint: { uk: 'Для секції', en: 'For the section' },
    }),
  ],
});
