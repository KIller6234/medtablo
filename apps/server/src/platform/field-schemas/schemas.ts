// Inputs of the field-schema routes of the superadmin (СА-9, ADR 0049). Strict: no unknown property.
import {
  FIELD_EXCEL_LIMITS,
  fieldSchemaDocSchema,
  nfc,
  UNSAFE_TEXT_ERROR,
  UNSAFE_TEXT_RE,
} from '@medtablo/shared';
import { z } from 'zod';
import { reasonSchema } from '../audit.js';

export const schemaIdParams = z.strictObject({
  id: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9_-]+$/),
});
export const revisionParams = schemaIdParams.extend({
  version: z.coerce.number().int().min(1).max(1_000_000),
});
export const listQuery = z.strictObject({
  productCode: z
    .string()
    .min(1)
    .max(32)
    .regex(/^[A-Za-z0-9_-]+$/)
    .optional(),
});

const name = nfc(
  z
    .string()
    .trim()
    .min(1)
    .max(120)
    .refine((v) => !UNSAFE_TEXT_RE.test(v), UNSAFE_TEXT_ERROR),
);

export const createBody = z.strictObject({
  productCode: z
    .string()
    .min(1)
    .max(32)
    .regex(/^[A-Za-z0-9_-]+$/),
  code: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/),
  name,
  doc: fieldSchemaDocSchema,
  reason: reasonSchema,
});

export const updateBody = z.strictObject({
  name,
  doc: fieldSchemaDocSchema,
  expectedVersion: z.number().int().min(1).max(1_000_000),
  confirmWarnings: z.boolean().default(false),
  reason: reasonSchema,
});

export const templateBody = z.strictObject({ lang: z.enum(['uk', 'en']).default('uk') });

const cell = z.union([
  z.string().max(FIELD_EXCEL_LIMITS.cell * 5),
  z.number(),
  z.boolean(),
  z.null(),
]);
export const validateBody = z.strictObject({
  matrix: z
    .array(z.array(cell).max(FIELD_EXCEL_LIMITS.columns * 2 + 1))
    .max(FIELD_EXCEL_LIMITS.rows + FIELD_EXCEL_LIMITS.headerScan + 1),
});
