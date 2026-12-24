// Zod builders shared by the sector products (ADR 0052 item 8): the same text rules as the rest of the core
// (NFC, no control characters), a real calendar day, `HH:MM`, and `{lang:{field}}` translations.
import { z } from 'zod';
import { LANGUAGE_CODE_PATTERN, MAX_LANGUAGE_CODE } from '../../i18n/limits.js';
import { nfc, UNSAFE_TEXT_ERROR, UNSAFE_TEXT_RE } from '../../schemas/text.js';
import { daysBetween } from './calendar.js';

export const text = (max: number, min = 0) =>
  nfc(
    z
      .string()
      .trim()
      .min(min)
      .max(max)
      .refine((v) => !UNSAFE_TEXT_RE.test(v), { message: UNSAFE_TEXT_ERROR }),
  );
export const idText = z.string().min(1).max(64);
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
export const hhmm = z.string().regex(TIME_RE, 'Час у форматі ГГ:ХХ');

/** `YYYY-MM-DD` that is a real calendar day. */
export const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((v) => {
    const d = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
  }, 'Некоректна дата')
  // A year outside 1900-2100 is a typo, and a date the database stores as it is (CHECK on the tables).
  .refine((v) => Number(v.slice(0, 4)) >= 1900 && Number(v.slice(0, 4)) <= 2100, 'Некоректний рік');

/** `{ lang: { field } }`: only known fields, valid language codes (never `uk`), short texts. */
export const trOf = <K extends string>(fields: Record<K, number>) =>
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

/** A day off or a holiday: `dateFrom..dateTo` of at most `maxDays` days. */
export const holidayInputOf = (o: { title: number; maxDays: number }) =>
  z
    .strictObject({
      dateFrom: isoDate,
      dateTo: isoDate,
      title: text(o.title, 1),
      translations: trOf({ title: o.title }).optional(),
    })
    .superRefine((v, ctx) => {
      if (v.dateFrom > v.dateTo) ctx.addIssue({ code: 'custom', message: 'Кінець раніше початку' });
      else if (daysBetween(v.dateFrom, v.dateTo) + 1 > o.maxDays) {
        ctx.addIssue({ code: 'custom', message: 'Забагато днів' });
      }
    });

export const parityInput = z.strictObject({ swapParity: z.boolean() });
