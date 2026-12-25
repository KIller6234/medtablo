// Product `education` (ADR 0051): limits, bodies of the API and the default field schema of a lesson.
// Pure (no Prisma, no Node API): the cabinet, the server and the board share it.
import { z } from 'zod';
import { fieldSchemaDocSchema, type FieldSchemaDoc, CUSTOM_KEY_RE } from '../../fields/schema.js';
import { LANGUAGE_CODE_PATTERN, MAX_LANGUAGE_CODE } from '../../i18n/limits.js';
import { nfc, UNSAFE_TEXT_ERROR, UNSAFE_TEXT_RE } from '../../schemas/text.js';

export {
  EDU_LIMITS,
  EDU_MODES,
  EDU_PRODUCT,
  WEEKDAYS,
  WEEK_KINDS,
  daysBetween,
  type EduMode,
  type WeekKind,
} from './limits.js';
import { EDU_LIMITS, EDU_MODES, WEEK_KINDS, daysBetween, type WeekKind } from './limits.js';

const text = (max: number, min = 0) =>
  nfc(
    z
      .string()
      .trim()
      .min(min)
      .max(max)
      .refine((v) => !UNSAFE_TEXT_RE.test(v), { message: UNSAFE_TEXT_ERROR }),
  );
const id = z.string().min(1).max(64);
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** `YYYY-MM-DD` that is a real calendar day. */
export const isoDate = z
  .string()
  .regex(DATE_RE)
  .refine((v) => {
    const d = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
  }, 'Некоректна дата');
const hhmm = z.string().regex(TIME_RE, 'Час у форматі ГГ:ХХ');
const lessonNumber = z.number().int().min(1).max(EDU_LIMITS.bells);
const weekday = z.number().int().min(1).max(7);
const span = z.number().int().min(1).max(EDU_LIMITS.maxSpan);

/** Does a pair that starts at `lessonNumber` and takes `span` bells fit the bells of the day? */
export const spanFits = (lessonNumber: number, spanOf: number): boolean =>
  lessonNumber + spanOf - 1 <= EDU_LIMITS.bells;

interface Placed {
  weekday: number;
  lessonNumber: number;
  span: number;
  week: WeekKind;
}

/**
 * Two lessons of ONE group conflict when they are on the same day, their weeks can meet (`all` meets every week,
 * the numerator never meets the denominator) and they take bells that partly intersect. The same bells are
 * subgroups (allowed since ADR 0051), bells that do not touch are fine.
 */
export function lessonsOverlap(a: Placed, b: Placed): boolean {
  if (a.weekday !== b.weekday) return false;
  if (a.week !== 'all' && b.week !== 'all' && a.week !== b.week) return false;
  if (a.lessonNumber === b.lessonNumber && a.span === b.span) return false;
  return a.lessonNumber < b.lessonNumber + b.span && b.lessonNumber < a.lessonNumber + a.span;
}

/** `{ lang: { field } }`: only known fields, valid language codes (never `uk`), short texts. */
const trOf = <K extends string>(fields: Record<K, number>) =>
  z
    .record(
      z.string().max(MAX_LANGUAGE_CODE).regex(LANGUAGE_CODE_PATTERN),
      z.strictObject(
        Object.fromEntries(
          Object.entries<number>(fields).map(([k, max]) => [k, text(max).optional()]),
        ) as Record<K, z.ZodOptional<ReturnType<typeof text>>>,
      ),
    )
    .refine((o) => Object.keys(o).length <= 20 && !('uk' in o), 'Некоректні переклади');
export const eduGroupTr = trOf({ name: EDU_LIMITS.groupName });
export const eduLessonTr = trOf({ subject: EDU_LIMITS.subject, teacher: EDU_LIMITS.teacher });
export const eduHolidayTr = trOf({ title: EDU_LIMITS.title });
export const eduSubstitutionTr = trOf({
  subject: EDU_LIMITS.subject,
  teacher: EDU_LIMITS.teacher,
  note: EDU_LIMITS.note,
});

/** Values of own fields (`x_…`) and nothing else; each value is checked by `validateRecord` on the server. */
export const eduExtraSchema = z
  .record(z.string().regex(CUSTOM_KEY_RE), z.union([z.string().max(2000), z.number(), z.null()]))
  .refine((o) => Object.keys(o).length <= EDU_LIMITS.extraKeys, 'Забагато власних полів');

export const eduGroupInput = z.strictObject({
  name: text(EDU_LIMITS.groupName, 1),
  translations: eduGroupTr.optional(),
});
export const eduGroupPatch = eduGroupInput
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Немає полів для зміни');

export const eduBellInput = z
  .strictObject({ number: lessonNumber, startTime: hhmm, endTime: hhmm })
  .refine((v) => v.startTime < v.endTime, { message: 'Початок має бути раніше кінця' });

/** The bells of the day in one request: replaced as a whole. */
export const eduBellsInput = z
  .strictObject({ bells: z.array(eduBellInput).max(EDU_LIMITS.bells) })
  .superRefine((v, ctx) => {
    const sorted = [...v.bells].sort((a, b) => a.number - b.number);
    sorted.forEach((b, i) => {
      if (i > 0 && sorted[i - 1]!.number === b.number) {
        ctx.addIssue({ code: 'custom', message: 'Номер дзвінка повторюється' });
      }
      if (i > 0 && sorted[i - 1]!.endTime > b.startTime) {
        ctx.addIssue({ code: 'custom', message: 'Уроки накладаються за часом' });
      }
    });
  });

const lessonBase = {
  groupId: id,
  weekday,
  lessonNumber,
  span,
  subject: text(EDU_LIMITS.subject, 1),
  teacher: text(EDU_LIMITS.teacher),
  room: text(EDU_LIMITS.room),
  week: z.enum(WEEK_KINDS),
  translations: eduLessonTr.optional(),
  extra: eduExtraSchema.optional(),
};
export const eduLessonInput = z
  .strictObject({
    ...lessonBase,
    span: lessonBase.span.default(1),
    teacher: lessonBase.teacher.default(''),
    room: lessonBase.room.default(''),
    week: lessonBase.week.default('all'),
  })
  .refine((v) => spanFits(v.lessonNumber, v.span), {
    message: 'Пара виходить за останній дзвінок',
    path: ['span'],
  });
export const eduLessonPatch = z
  .strictObject(lessonBase)
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Немає полів для зміни');

export const eduSubstitutionInput = z
  .strictObject({
    groupId: id,
    date: isoDate,
    lessonNumber,
    cancelled: z.boolean().default(false),
    subject: text(EDU_LIMITS.subject).default(''),
    teacher: text(EDU_LIMITS.teacher).default(''),
    room: text(EDU_LIMITS.room).default(''),
    note: text(EDU_LIMITS.note).default(''),
    translations: eduSubstitutionTr.optional(),
  })
  .refine((v) => v.cancelled || v.subject !== '', {
    message: 'Вкажіть предмет або позначте урок скасованим',
    path: ['subject'],
  });

export const eduHolidayInput = z
  .strictObject({
    dateFrom: isoDate,
    dateTo: isoDate,
    title: text(EDU_LIMITS.title, 1),
    translations: eduHolidayTr.optional(),
  })
  .superRefine((v, ctx) => {
    if (v.dateFrom > v.dateTo) ctx.addIssue({ code: 'custom', message: 'Кінець раніше початку' });
    else if (daysBetween(v.dateFrom, v.dateTo) + 1 > EDU_LIMITS.holidayDays) {
      ctx.addIssue({ code: 'custom', message: 'Забагато днів' });
    }
  });

/** The parity and the kind of institution; changing the kind needs `confirmMode` (the cabinet asks first). */
export const eduSettingsInput = z
  .strictObject({
    swapParity: z.boolean().optional(),
    mode: z.enum(EDU_MODES).optional(),
    confirmMode: z.literal(true).optional(),
  })
  .refine((v) => v.swapParity !== undefined || v.mode !== undefined, {
    message: 'Немає полів для зміни',
  });

/** The binding of a screen to the education board (`null` group = all groups). */
export const eduScreenBinding = z.strictObject({
  template: z.enum(['medical', 'education']),
  eduGroupId: id.nullable(),
  eduAllBranches: z.boolean().optional(),
});

export const eduListQuery = z.strictObject({ groupId: id.optional(), from: isoDate.optional() });

export type EduGroupInput = z.output<typeof eduGroupInput>;
export type EduLessonInput = z.output<typeof eduLessonInput>;
export type EduBellInput = z.output<typeof eduBellInput>;
export type EduSubstitutionInput = z.output<typeof eduSubstitutionInput>;
export type EduHolidayInput = z.output<typeof eduHolidayInput>;

/**
 * The default schema of a lesson record (СФ-1): what the Excel template and the import check. The group
 * is a text (the name of the group); the weekday and the kind of week are lists.
 */
export const EDU_LESSON_SCHEMA: FieldSchemaDoc = fieldSchemaDocSchema.parse({
  v: 1,
  fields: [
    {
      key: 'group',
      type: 'text',
      label: { uk: 'Група / клас', en: 'Group / class' },
      hint: { uk: 'Назва, як у кабінеті', en: 'The name as in the cabinet' },
      required: true,
      showOnBoard: true,
      showInTable: true,
      maxLength: EDU_LIMITS.groupName,
    },
    {
      key: 'weekday',
      type: 'select',
      label: { uk: 'День тижня', en: 'Weekday' },
      hint: { uk: 'Пн…Нд', en: 'Mon…Sun' },
      required: true,
      showOnBoard: true,
      showInTable: true,
      options: [
        ['1', 'Понеділок', 'Monday'],
        ['2', 'Вівторок', 'Tuesday'],
        ['3', 'Середа', 'Wednesday'],
        ['4', 'Четвер', 'Thursday'],
        ['5', "П'ятниця", 'Friday'],
        ['6', 'Субота', 'Saturday'],
        ['7', 'Неділя', 'Sunday'],
      ].map(([value, uk, en]) => ({ value, label: { uk, en } })),
    },
    {
      key: 'lesson',
      type: 'number',
      label: { uk: 'Номер уроку', en: 'Lesson number' },
      hint: { uk: '1–14, час береться з дзвінків', en: '1–14, the time comes from the bells' },
      required: true,
      showOnBoard: true,
      showInTable: true,
      min: 1,
      max: EDU_LIMITS.bells,
      decimals: 0,
    },
    {
      key: 'subject',
      type: 'text',
      label: { uk: 'Предмет', en: 'Subject' },
      hint: { uk: '', en: '' },
      required: true,
      showOnBoard: true,
      showInTable: true,
      maxLength: EDU_LIMITS.subject,
    },
    {
      key: 'teacher',
      type: 'text',
      label: { uk: 'Викладач', en: 'Teacher' },
      hint: { uk: '', en: '' },
      required: false,
      showOnBoard: true,
      showInTable: true,
      maxLength: EDU_LIMITS.teacher,
    },
    {
      key: 'room',
      type: 'text',
      label: { uk: 'Аудиторія', en: 'Room' },
      hint: { uk: '', en: '' },
      required: false,
      showOnBoard: true,
      showInTable: true,
      maxLength: EDU_LIMITS.room,
    },
    {
      key: 'week',
      type: 'select',
      label: { uk: 'Тиждень', en: 'Week' },
      hint: { uk: 'Щотижня, чисельник або знаменник', en: 'Every week, numerator or denominator' },
      required: false,
      showOnBoard: false,
      showInTable: true,
      options: [
        ['all', 'Щотижня', 'Every week'],
        ['odd', 'Чисельник', 'Numerator'],
        ['even', 'Знаменник', 'Denominator'],
      ].map(([value, uk, en]) => ({ value, label: { uk, en } })),
    },
  ],
});

const LESSON_FIELD = EDU_LESSON_SCHEMA.fields.find((f) => f.key === 'lesson')!;
const at = (key: string) => EDU_LESSON_SCHEMA.fields.findIndex((f) => f.key === key);

/**
 * The lesson record of a university (ADR 0056): the lesson number is the first bell of the pair, `span` says how many
 * bells it takes and `corpus` names the branch (it must be the active one on import). The school schema is unchanged.
 */
export const EDU_LESSON_SCHEMA_HIGHER: FieldSchemaDoc = fieldSchemaDocSchema.parse({
  v: 1,
  fields: (() => {
    const fields = [...EDU_LESSON_SCHEMA.fields];
    fields[at('lesson')] = {
      ...LESSON_FIELD,
      label: { uk: 'Номер пари (перший дзвінок)', en: 'Class number (first bell)' },
      hint: { uk: '1–14, час береться з дзвінків', en: '1–14, the time comes from the bells' },
    };
    const teacher = fields[at('teacher')]!;
    fields[at('teacher')] = {
      ...teacher,
      label: { uk: 'Викладач', en: 'Instructor' },
    };
    const room = fields[at('room')]!;
    fields[at('room')] = { ...room, label: { uk: 'Аудиторія', en: 'Room' } };
    fields.splice(at('lesson') + 1, 0, {
      key: 'span',
      type: 'number',
      label: { uk: 'Пар (дзвінків)', en: 'Bells in the class' },
      hint: { uk: '1–4, порожньо = 1', en: '1–4, empty = 1' },
      required: false,
      showOnBoard: false,
      showInTable: true,
      min: 1,
      max: EDU_LIMITS.maxSpan,
      decimals: 0,
    });
    fields.push({
      key: 'corpus',
      type: 'text',
      label: { uk: 'Корпус', en: 'Building' },
      hint: {
        uk: 'Філія; порожньо = обрана зараз',
        en: 'The branch; empty = the one chosen now',
      },
      required: false,
      showOnBoard: false,
      showInTable: true,
      maxLength: 80,
    });
    return fields;
  })(),
});
