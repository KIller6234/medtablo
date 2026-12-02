import { z } from 'zod';
import { DEFAULT_THEME, themeSchema } from './appearance.js';
import { DAYS_COUNT } from './doctor.js';

/**
 * What a paired screen may read (ADR 0005, section 2: explicit allow-list, never a spread of rows).
 * No ids of other screens/floors, no organizationId, no settings, no translations yet (4.x).
 */
export const playerDoctorSchema = z.object({
  id: z.string(),
  /** Number of the doctor's floor; null for a legacy row without a floor. */
  floorNumber: z.number().int().nullable(),
  spec: z.string(),
  name: z.string(),
  cabinet: z.string(),
  hours: z.array(z.string()).length(DAYS_COUNT),
  note: z.string(),
  isOff: z.boolean(),
});
export type PlayerDoctor = z.infer<typeof playerDoctorSchema>;

export const playerStateSchema = z.object({
  serverTime: z.string(),
  organization: z.object({
    name: z.string(),
    subtitle: z.string(),
    logoUrl: z.string().nullable(),
  }),
  /** The floor this screen is bound to; null = all floors. */
  floor: z.object({ number: z.number().int(), name: z.string() }).nullable(),
  /** Board look: only what the player needs to draw (no ids, no other settings). */
  look: z.object({ theme: themeSchema.catch(DEFAULT_THEME), largeText: z.boolean() }),
  doctors: z.array(playerDoctorSchema),
});
export type PlayerState = z.infer<typeof playerStateSchema>;
