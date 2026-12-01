import { z } from 'zod';

/** Mon..Fri. */
export const DAYS_COUNT = 5;

/** Field limits shared by the schema, the admin inputs and the error texts. */
export const DOCTOR_LIMITS = {
  spec: 120,
  name: 160,
  cabinet: 16,
  note: 200,
  /** One day's hours as typed (the normalised form is shorter). */
  hours: 24,
  /** Doctors per organization (a sanity cap, far above real clinics). */
  perOrganization: 2000,
} as const;

const HOURS_RE = /^(\d{1,2}):(\d{2})\s*[-–—]\s*(\d{1,2}):(\d{2})$/;
const toMinutes = (h: string, m: string): number | null => {
  const hh = Number(h);
  const mm = Number(m);
  return hh <= 23 && mm <= 59 ? hh * 60 + mm : null;
};
const hhmm = (min: number) =>
  `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

/**
 * Normalises one day's hours: "8:00-14:00" / "08:00 — 14:00" -> "08:00–14:00" (en dash, 24h,
 * start < end). Empty string = no appointments. Returns null when the value is not valid.
 */
export function normalizeDayHours(value: string): string | null {
  const v = value.trim();
  if (v === '') return '';
  const m = HOURS_RE.exec(v);
  if (!m) return null;
  const from = toMinutes(m[1]!, m[2]!);
  const to = toMinutes(m[3]!, m[4]!);
  if (from === null || to === null || from >= to) return null;
  return `${hhmm(from)}–${hhmm(to)}`;
}

export const HOURS_ERROR = 'Години у форматі ГГ:ХХ–ГГ:ХХ (початок раніше кінця) або порожньо';

export const dayHoursSchema = z
  .string()
  .max(DOCTOR_LIMITS.hours, HOURS_ERROR)
  .transform((value, ctx) => {
    const n = normalizeDayHours(value);
    if (n === null) {
      ctx.addIssue({ code: 'custom', message: HOURS_ERROR });
      return z.NEVER;
    }
    return n;
  });

export const doctorHoursSchema = z.array(dayHoursSchema).length(DAYS_COUNT);

/** Control, format (bidi marks/overrides, zero-width, BOM, soft hyphen) and line/paragraph separators: text spoofing on the screens. */
const UNSAFE_TEXT_RE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
export const UNSAFE_TEXT_ERROR = 'Текст містить недопустимі керівні символи';
const safeText = (max: number, min = 0) =>
  z
    .string()
    .trim()
    .min(min)
    .max(max)
    .refine((v) => !UNSAFE_TEXT_RE.test(v), { message: UNSAFE_TEXT_ERROR });

const id = z.string().min(1).max(64);
const spec = safeText(DOCTOR_LIMITS.spec, 1);
const name = safeText(DOCTOR_LIMITS.name, 1);
const cabinet = safeText(DOCTOR_LIMITS.cabinet);
const note = safeText(DOCTOR_LIMITS.note);

/** Doctor as the admin API returns it (translations are not part of 2.2). */
export const doctorSchema = z.object({
  id: z.string(),
  floorId: z.string().nullable(),
  spec: z.string(),
  name: z.string(),
  cabinet: z.string(),
  hours: z.array(z.string()).length(DAYS_COUNT),
  note: z.string(),
  isOff: z.boolean(),
  sortOrder: z.number().int(),
});
export type Doctor = z.infer<typeof doctorSchema>;

export const doctorListResponseSchema = z.object({ items: z.array(doctorSchema) });
export type DoctorListResponse = z.infer<typeof doctorListResponseSchema>;

/** The editable text fields of one doctor, as the Excel import validates each row. */
export const doctorImportFieldsSchema = z.object({
  spec,
  name,
  cabinet,
  hours: doctorHoursSchema,
  note,
});
export type DoctorImportFields = z.infer<typeof doctorImportFieldsSchema>;

/** Only known fields: `translations` (and anything else) is rejected, never silently stored. */
export const doctorCreateSchema = z
  .object({
    floorId: id,
    spec,
    name,
    cabinet: cabinet.default(''),
    hours: doctorHoursSchema.default(() => Array<string>(DAYS_COUNT).fill('')),
    note: note.default(''),
    isOff: z.boolean().default(false),
  })
  .strict();
export type DoctorCreate = z.input<typeof doctorCreateSchema>;

export const doctorPatchSchema = z
  .object({
    floorId: id,
    spec,
    name,
    cabinet,
    hours: doctorHoursSchema,
    note,
    isOff: z.boolean(),
  })
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Немає полів для зміни' });
export type DoctorPatch = z.input<typeof doctorPatchSchema>;

export const doctorListQuerySchema = z.object({
  floorId: id.optional(),
  q: z.string().trim().max(100).optional(),
});
export type DoctorListQuery = z.infer<typeof doctorListQuerySchema>;

/** New order of all doctors of one floor. */
export const doctorReorderSchema = z
  .object({ floorId: id, ids: z.array(id).min(1).max(1000) })
  .strict()
  .refine((v) => new Set(v.ids).size === v.ids.length, { message: 'Повторювані id' });
export type DoctorReorder = z.infer<typeof doctorReorderSchema>;
