// Filters of the global screens list (СА-5).
import { UNSAFE_TEXT_ERROR, UNSAFE_TEXT_RE } from '@medtablo/shared';
import { z } from 'zod';
import { reasonSchema } from '../audit.js';

export const listQuery = z
  .object({
    client: z
      .string()
      .max(64)
      .regex(/^[A-Za-z0-9_-]+$/)
      .optional(),
    status: z.enum(['online', 'offline']).optional(),
    search: z
      .string()
      .trim()
      .max(100)
      .refine((v) => !UNSAFE_TEXT_RE.test(v), UNSAFE_TEXT_ERROR)
      .transform((v) => v.normalize('NFC'))
      .optional(),
    page: z.coerce.number().int().min(1).max(100_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict();
export type ScreensQuery = z.output<typeof listQuery>;

export const screenParams = z
  .object({
    id: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z0-9_-]+$/),
  })
  .strict();

/** The reason is mandatory for every change of the platform (ДП-11). */
export const unpairBody = z.object({ reason: reasonSchema }).strict();
