// Board branding (P2.14, ADR 0045): what the board receives. The editing rules (limits, the veil floor,
// the footer checks) live in board-brand-edit.ts so the player bundle does not carry them.
import { z } from 'zod';
import { HEX_COLOR_RE } from '../appearance/contrast.js';
import { logoUrlSchema } from './logo.js';

/** What the board gets in its state: only the parts that are set. Any malformed part drops the whole block (the plain theme). */
export const boardBrandStateSchema = z.object({
  bgColor: z.string().regex(HEX_COLOR_RE).optional(),
  bgUrl: logoUrlSchema.optional(),
  dim: z.number().min(0).max(100).optional(),
  footer: z.object({ uk: z.string(), en: z.string().optional() }).optional(),
});
export type BoardBrandState = z.infer<typeof boardBrandStateSchema>;
