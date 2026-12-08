// Filters of the platform journal (СА-13). The days are calendar days of Europe/Kyiv, inclusive.
import { UNSAFE_TEXT_ERROR, UNSAFE_TEXT_RE } from '@medtablo/shared';
import { z } from 'zod';
import { isDay } from '../clients/dates.js';

/** At the largest page size this is an OFFSET of 100 000 rows. */
const MAX_PAGE = 1000;
const day = z.string().refine(isDay, 'Некоректна дата');

export const journalQuery = z
  .object({
    from: day.optional(),
    to: day.optional(),
    /** A part of the login or email, also of the support user behind a support session. */
    actor: z
      .string()
      .trim()
      .max(254)
      .refine((v) => !UNSAFE_TEXT_RE.test(v), UNSAFE_TEXT_ERROR)
      .optional(),
    /** Dotted action names such as `branding.logo_update`. */
    action: z
      .string()
      .min(1)
      .max(100)
      .regex(/^[A-Za-z0-9_.:-]+$/)
      .optional(),
    client: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z0-9_-]+$/)
      .optional(),
    actorType: z.enum(['platform', 'partner', 'client', 'system']).optional(),
    // page * pageSize stays within 100 000 rows: a deep OFFSET is a slow scan, narrow the filter instead.
    page: z.coerce.number().int().min(1).max(MAX_PAGE).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict()
  .refine((v) => !v.from || !v.to || v.from <= v.to, {
    path: ['to'],
    message: 'Кінець періоду раніше за початок',
  });
export type JournalQuery = z.output<typeof journalQuery>;
