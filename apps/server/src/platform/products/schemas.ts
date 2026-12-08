// Input of the catalogue routes (ДП-1). Strict: the code, the field schema and the screen templates
// are not editable, so a body naming them is refused.
import { nfc, UNSAFE_TEXT_ERROR, UNSAFE_TEXT_RE } from '@medtablo/shared';
import { z } from 'zod';
import { reasonSchema } from '../audit.js';

export const productParams = z.object({
  code: z
    .string()
    .min(1)
    .max(32)
    .regex(/^[A-Za-z0-9_-]+$/),
});

/** Line breaks and tabs are allowed where `multiline` says so. */
const text = (max: number, min: number, multiline = false) =>
  nfc(
    z
      .string()
      .trim()
      .min(min)
      .max(max)
      .refine(
        (v) => !UNSAFE_TEXT_RE.test(multiline ? v.replace(/[\r\n\t]/g, '') : v),
        UNSAFE_TEXT_ERROR,
      ),
  );

export const productBody = z
  .object({
    name: text(120, 1),
    description: text(2000, 0, true),
    status: z.enum(['draft', 'on_sale', 'retired']),
    reason: reasonSchema,
  })
  .strict();
export type ProductBody = z.output<typeof productBody>;
