// Inputs of the support routes of the superadmin (СА-8).
import {
  SUPPORT_STATUSES,
  supportSearchSchema,
  UNSAFE_TEXT_ERROR,
  UNSAFE_TEXT_RE,
} from '@medtablo/shared';
import { z } from 'zod';

const id = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/);

export const idParams = z.strictObject({ id });

export const listQuery = z.strictObject({
  status: z.enum(SUPPORT_STATUSES).optional(),
  client: id.optional(),
  search: supportSearchSchema.optional(),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
});
export type SupportListQuery = z.output<typeof listQuery>;

export const refuseControl = (v: string) => !UNSAFE_TEXT_RE.test(v);
export { UNSAFE_TEXT_ERROR };
