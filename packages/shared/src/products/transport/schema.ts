// Product `transport` (ADR 0054): bodies of the API and the default field schema of a departure. Pure (no Prisma,
// no Node API): the cabinet, the server and the board share it.
import { z } from 'zod';
import { CUSTOM_KEY_RE, fieldSchemaDocSchema, type FieldSchemaDoc } from '../../fields/schema.js';
import { hhmm, holidayInputOf, idText, isoDate, text, trOf } from '../common/schema.js';
import {
  ALL_DAYS,
  TRANSPORT_GROUPS,
  TRANSPORT_KINDS,
  TRANSPORT_LIMITS as L,
  TRANSPORT_STATUSES,
} from './limits.js';

export {
  ALL_DAYS,
  TRANSPORT_GROUPS,
  TRANSPORT_KINDS,
  TRANSPORT_LIMITS,
  TRANSPORT_PRODUCT,
  TRANSPORT_STATUSES,
} from './limits.js';
export type { TransportGroup, TransportKind, TransportStatus } from './limits.js';

const nonEmpty = (v: object) => Object.keys(v).length > 0;
const delay = z.number().int().min(1).max(L.delayMax);
const mask = z.number().int().min(0).max(ALL_DAYS);
const optTime = z.union([hhmm, z.literal('')]);

export const transportStopTr = trOf({ name: L.stopName });
export const transportRouteTr = trOf({
  name: L.routeName,
  carrier: L.carrier,
  destination: L.destination,
});
export const transportDepartureTr = trOf({ note: L.note });
export const transportHolidayTr = trOf({ title: L.title });

/** Values of own fields (`x_…`) and nothing else; each value is checked by `validateRecord` on the server. */
export const transportExtraSchema = z
  .record(z.string().regex(CUSTOM_KEY_RE), z.union([z.string().max(2000), z.number(), z.null()]))
  .refine((o) => Object.keys(o).length <= L.extraKeys, 'Забагато власних полів');

export const transportStopInput = z.strictObject({
  name: text(L.stopName, 1),
  platforms: z.number().int().min(1).max(L.platformsMax).nullable().optional(),
  translations: transportStopTr.optional(),
});
export const transportStopPatch = transportStopInput
  .partial()
  .refine(nonEmpty, 'Немає полів для зміни');

const routeFields = {
  name: text(L.routeName, 1),
  carrier: text(L.carrier),
  kind: z.enum(TRANSPORT_KINDS),
  destination: text(L.destination),
  translations: transportRouteTr.optional(),
};
export const transportRouteInput = z.strictObject({
  ...routeFields,
  carrier: routeFields.carrier.default(''),
  kind: routeFields.kind.default('bus'),
  destination: routeFields.destination.default(''),
});
// A patch has no defaults: a field that is not sent must stay as it is.
export const transportRoutePatch = z
  .strictObject(routeFields)
  .partial()
  .refine(nonEmpty, 'Немає полів для зміни');

const DELAY_MSG = {
  message: 'Затримка в хвилинах потрібна саме зі станом «Затримка»',
  path: ['delayMin'],
};
const DAYS_MSG = {
  message: 'Вкажіть або дні тижня, або одну дату',
  path: ['days'],
};
const departureBase = {
  routeId: idText,
  stopId: idText,
  platform: text(L.platform),
  days: mask,
  /** One date instead of weekdays (a single trip). */
  date: isoDate.nullable(),
  time: hhmm,
  arrive: optTime,
  status: z.enum(TRANSPORT_STATUSES),
  delayMin: delay.nullable(),
  note: text(L.note),
  translations: transportDepartureTr.optional(),
  extra: transportExtraSchema.optional(),
};
export const transportDepartureInput = z
  .strictObject({
    ...departureBase,
    platform: departureBase.platform.default(''),
    days: departureBase.days.default(0),
    date: departureBase.date.default(null),
    arrive: departureBase.arrive.default(''),
    status: departureBase.status.default('scheduled'),
    delayMin: departureBase.delayMin.default(null),
    note: departureBase.note.default(''),
  })
  .refine((v) => v.days > 0 !== (v.date !== null), DAYS_MSG)
  .refine((v) => (v.status === 'delayed') === (v.delayMin !== null), DELAY_MSG);
export const transportDeparturePatch = z
  .strictObject(departureBase)
  .partial()
  .refine(nonEmpty, 'Немає полів для зміни');

/** One departure on one date: a status, a delay, another platform or another time (`''` = not changed). */
export const transportChangeInput = z
  .strictObject({
    departureId: idText,
    date: isoDate,
    status: z.enum(TRANSPORT_STATUSES).default('scheduled'),
    delayMin: delay.nullable().default(null),
    platform: text(L.platform).default(''),
    time: optTime.default(''),
    note: text(L.note).default(''),
    translations: transportDepartureTr.optional(),
  })
  .superRefine((v, ctx) => {
    if ((v.status === 'delayed') !== (v.delayMin !== null)) {
      ctx.addIssue({ code: 'custom', path: ['delayMin'], message: DELAY_MSG.message });
    }
    if (v.status === 'scheduled' && v.platform === '' && v.time === '' && v.note === '') {
      ctx.addIssue({
        code: 'custom',
        path: ['status'],
        message: 'Вкажіть, що змінилося: стан, платформу, час або коментар',
      });
    }
  });

export const transportHolidayInput = holidayInputOf({ title: L.title, maxDays: L.holidayDays });
export const transportSettingsInput = z.strictObject({
  pageSize: z.number().int().min(L.pageMin).max(L.pageMax),
  soonMin: z.number().int().min(L.soonMin).max(L.soonMax),
  horizonHours: z.number().int().min(L.horizonMin).max(L.horizonMax),
  groupBy: z.enum(TRANSPORT_GROUPS),
});
export type TransportSettings = z.output<typeof transportSettingsInput>;
export const TRANSPORT_SETTINGS_DEFAULT: TransportSettings = {
  pageSize: L.pageDefault,
  soonMin: L.soonDefault,
  horizonHours: L.horizonDefault,
  groupBy: 'time',
};

/** The binding of a screen to the departures board (`null` stop = all stops). */
export const transportScreenBinding = z.strictObject({
  template: z.enum(['medical', 'education', 'sport', 'culture', 'transport']),
  transportStopId: idText.nullable(),
});
export const transportListQuery = z.strictObject({
  routeId: idText.optional(),
  stopId: idText.optional(),
});
export const transportChangeQuery = z.strictObject({
  departureId: idText.optional(),
  from: isoDate.optional(),
});

export type TransportStopInput = z.output<typeof transportStopInput>;
export type TransportRouteInput = z.output<typeof transportRouteInput>;
export type TransportDepartureInput = z.output<typeof transportDepartureInput>;
export type TransportChangeInput = z.output<typeof transportChangeInput>;
export type TransportHolidayInput = z.output<typeof transportHolidayInput>;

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
 * The default schema of a departure record (СФ-1): what the Excel template and the import check. The route and
 * the stop are texts (their names as in the cabinet); `carrier`, `kind` and `destination` describe the ROUTE.
 */
export const TRANSPORT_DEPARTURE_SCHEMA: FieldSchemaDoc = fieldSchemaDocSchema.parse({
  v: 1,
  fields: [
    field('route', 'text', 'Маршрут', 'Route', {
      required: true,
      maxLength: L.routeName,
      hint: { uk: 'Номер чи назва, як у кабінеті', en: 'Number or name as in the cabinet' },
    }),
    field('stop', 'text', 'Зупинка', 'Stop', {
      required: true,
      maxLength: L.stopName,
      hint: { uk: 'Станція, зупинка, вокзал', en: 'Station, stop, terminal' },
    }),
    field('platform', 'text', 'Платформа', 'Platform', { maxLength: L.platform }),
    field('days', 'text', 'Дні', 'Days', {
      maxLength: 60,
      hint: {
        uk: 'Пн-Пт, Сб,Нд, 1-5, щодня; порожньо, якщо вказано дату',
        en: 'Mon-Fri, Sat,Sun, 1-5, daily; empty if a date is given',
      },
    }),
    field('date', 'date', 'Дата', 'Date', {
      hint: {
        uk: 'Для одного рейсу: РРРР-ММ-ДД або ДД.ММ.РРРР',
        en: 'For a single trip: YYYY-MM-DD or DD.MM.YYYY',
      },
    }),
    field('time', 'time', 'Відправлення', 'Departure', { required: true }),
    field('arrival', 'time', 'Прибуття', 'Arrival'),
    field('status', 'select', 'Стан', 'Status', {
      hint: { uk: 'Порожньо: за розкладом', en: 'Empty: as scheduled' },
      options: sel([
        ['scheduled', 'За розкладом', 'Scheduled'],
        ['boarding', 'Посадка', 'Boarding'],
        ['departed', 'Відправлено', 'Departed'],
        ['delayed', 'Затримка', 'Delayed'],
        ['cancelled', 'Скасовано', 'Cancelled'],
        ['arrived', 'Прибуло', 'Arrived'],
      ]),
    }),
    field('delay', 'number', 'Затримка, хв', 'Delay, min', {
      min: 1,
      max: L.delayMax,
      decimals: 0,
      hint: { uk: 'Лише зі станом «Затримка»', en: 'Only with the status Delayed' },
    }),
    field('note', 'text', 'Коментар', 'Note', { maxLength: L.note }),
    field('carrier', 'text', 'Перевізник', 'Carrier', {
      showOnBoard: false,
      maxLength: L.carrier,
      hint: { uk: 'Для маршруту', en: 'For the route' },
    }),
    field('kind', 'select', 'Вид', 'Kind', {
      showOnBoard: false,
      hint: { uk: 'Для маршруту', en: 'For the route' },
      options: sel([
        ['bus', 'Автобус', 'Bus'],
        ['train', 'Потяг', 'Train'],
        ['tram', 'Трамвай', 'Tram'],
        ['metro', 'Метро', 'Metro'],
        ['other', 'Інше', 'Other'],
      ]),
    }),
    field('destination', 'text', 'Напрямок', 'Destination', {
      showOnBoard: false,
      maxLength: L.destination,
      hint: { uk: 'Для маршруту: кінцева зупинка', en: 'For the route: the terminus' },
    }),
  ],
});
