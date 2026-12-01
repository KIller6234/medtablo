import { z } from 'zod';

/** Floor as the admin API returns it (read-only in 2.2; editing arrives with 2.4). */
export const floorSchema = z.object({
  id: z.string(),
  number: z.number().int(),
  name: z.string(),
  shelter: z.string(),
});
export type Floor = z.infer<typeof floorSchema>;

export const floorListResponseSchema = z.object({ items: z.array(floorSchema) });
export type FloorListResponse = z.infer<typeof floorListResponseSchema>;
