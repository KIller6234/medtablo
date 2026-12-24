// Product `culture` (ADR 0053): bodies of the API and the default field schema of a show. Pure (no Prisma,
// no Node API): the cabinet, the server and the board share it.
import { z } from 'zod';
import { CUSTOM_KEY_RE, fieldSchemaDocSchema, type FieldSchemaDoc } from '../../fields/schema.js';
import { hhmm, holidayInputOf, idText, isoDate, text, trOf } from '../common/schema.js';
import { CULTURE_LIMITS as L, SHOW_STATUSES } from './limits.js';

export { AGE_PRESETS, CULTURE_LIMITS, CULTURE_PRODUCT, SHOW_STATUSES } from './limits.js';
export type { ShowStatus } from './limits.js';

const nonEmpty = (v: object) => Object.keys(v).length > 0;
const duration = z.number().int().min(1).max(L.durationMax);

export const cultureVenueTr = trOf({ name: L.venueName });
export const cultureEventTr = trOf({
  title: L.eventTitle,
  kind: L.kind,
  description: L.description,
});
export const cultureShowTr = trOf({ price: L.price, note: L.note });
export const cultureHolidayTr = trOf({ title: L.title });

/** Values of own fields (`x_…`) and nothing else; each value is checked by `validateRecord` on the server. */
export const cultureExtraSchema = z
  .record(z.string().regex(CUSTOM_KEY_RE), z.union([z.string().max(2000), z.number(), z.null()]))
  .refine((o) => Object.keys(o).length <= L.extraKeys, 'Забагато власних полів');

export const cultureVenueInput = z.strictObject({
  name: text(L.venueName, 1),
  capacity: z.number().int().min(1).max(L.capacityMax).nullable().optional(),
  translations: cultureVenueTr.optional(),
});
export const cultureVenuePatch = cultureVenueInput
  .partial()
  .refine(nonEmpty, 'Немає полів для зміни');

const eventFields = {
  title: text(L.eventTitle, 1),
  kind: text(L.kind),
  ageLimit: text(L.ageLimit),
  durationMin: duration.nullable().optional(),
  description: text(L.description),
  translations: cultureEventTr.optional(),
};
export const cultureEventInput = z.strictObject({
  ...eventFields,
  kind: eventFields.kind.default(''),
  ageLimit: eventFields.ageLimit.default(''),
  description: eventFields.description.default(''),
});
// A patch has no defaults: a field that is not sent must stay as it is.
export const cultureEventPatch = z
  .strictObject(eventFields)
  .partial()
  .refine(nonEmpty, 'Немає полів для зміни');

const before = { message: 'Початок має бути раніше кінця', path: ['endTime'] };
const showBase = {
  eventId: idText,
  venueId: idText,
  date: isoDate,
  startTime: hhmm,
  /** `''` = not given: the server fills it from the duration of the event (or refuses). */
  endTime: z.union([hhmm, z.literal('')]),
  price: text(L.price),
  status: z.enum(SHOW_STATUSES),
  note: text(L.note),
  translations: cultureShowTr.optional(),
  extra: cultureExtraSchema.optional(),
};
export const cultureShowInput = z
  .strictObject({
    ...showBase,
    endTime: showBase.endTime.default(''),
    price: showBase.price.default(''),
    status: showBase.status.default('scheduled'),
    note: showBase.note.default(''),
  })
  .refine((v) => v.endTime === '' || v.startTime < v.endTime, before);
export const cultureShowPatch = z
  .strictObject(showBase)
  .partial()
  .refine(nonEmpty, 'Немає полів для зміни')
  .refine(
    (v) =>
      v.startTime === undefined ||
      v.endTime === undefined ||
      v.endTime === '' ||
      v.startTime < v.endTime,
    before,
  );

export const cultureHolidayInput = holidayInputOf({ title: L.title, maxDays: L.holidayDays });
export const cultureSettingsInput = z.strictObject({
  horizonDays: z.number().int().min(L.horizonMin).max(L.horizonMax),
});

/** The binding of a screen to the culture board (`null` venue = all halls). */
export const cultureScreenBinding = z.strictObject({
  template: z.enum(['medical', 'education', 'sport', 'culture']),
  cultureVenueId: idText.nullable(),
});
export const cultureListQuery = z.strictObject({
  eventId: idText.optional(),
  venueId: idText.optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
});

export type CultureVenueInput = z.output<typeof cultureVenueInput>;
export type CultureEventInput = z.output<typeof cultureEventInput>;
export type CultureShowInput = z.output<typeof cultureShowInput>;
export type CultureHolidayInput = z.output<typeof cultureHolidayInput>;

const sel = (rows: readonly (readonly [string, string, string])[]) =>
  rows.map(([value, uk, en]) => ({ value, label: { uk, en } }));
const field = (
  key: string,
  type: 'text' | 'number' | 'select' | 'time' | 'date',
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
 * The default schema of a show record (СФ-1): what the Excel template and the import check. The event and
 * the hall are texts (their names as in the cabinet); `kind`, `age` and `duration` describe the EVENT.
 */
export const CULTURE_SHOW_SCHEMA: FieldSchemaDoc = fieldSchemaDocSchema.parse({
  v: 1,
  fields: [
    field('event', 'text', 'Подія', 'Event', {
      required: true,
      maxLength: L.eventTitle,
      hint: { uk: 'Назва, як у кабінеті', en: 'The title as in the cabinet' },
    }),
    field('venue', 'text', 'Зал', 'Hall', {
      required: true,
      maxLength: L.venueName,
      hint: { uk: 'Зал, сцена, виставковий простір', en: 'Hall, stage, exhibition space' },
    }),
    field('date', 'date', 'Дата', 'Date', {
      required: true,
      hint: { uk: 'РРРР-ММ-ДД або ДД.ММ.РРРР', en: 'YYYY-MM-DD or DD.MM.YYYY' },
    }),
    field('start', 'time', 'Початок', 'Start', { required: true }),
    field('end', 'time', 'Кінець', 'End', {
      hint: {
        uk: 'Порожньо: початок плюс тривалість події',
        en: 'Empty: the start plus the duration of the event',
      },
    }),
    field('price', 'text', 'Ціна', 'Price', { maxLength: L.price }),
    field('status', 'select', 'Статус', 'Status', {
      hint: { uk: 'Порожньо: за розкладом', en: 'Empty: as scheduled' },
      options: sel([
        ['scheduled', 'За розкладом', 'Scheduled'],
        ['sold_out', 'Квитків немає', 'Sold out'],
        ['cancelled', 'Скасовано', 'Cancelled'],
        ['moved', 'Перенесено', 'Moved'],
        ['free_entry', 'Вхід вільний', 'Free entry'],
      ]),
    }),
    field('note', 'text', 'Коментар', 'Note', { maxLength: L.note }),
    field('kind', 'text', 'Жанр', 'Kind', {
      showOnBoard: false,
      maxLength: L.kind,
      hint: { uk: 'Для події', en: 'For the event' },
    }),
    field('age', 'text', 'Вік', 'Age limit', {
      showOnBoard: false,
      maxLength: L.ageLimit,
      hint: { uk: 'Для події: 0+, 6+, 12+, 16+, 18+', en: 'For the event: 0+, 6+, 12+, 16+, 18+' },
    }),
    field('duration', 'number', 'Тривалість, хв', 'Duration, min', {
      showOnBoard: false,
      min: 1,
      max: L.durationMax,
      decimals: 0,
      hint: { uk: 'Для події', en: 'For the event' },
    }),
  ],
});
