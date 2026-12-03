import { z } from 'zod';
import { DEFAULT_THEME, themeSchema } from './appearance.js';
import {
  MAX_LANGUAGE_CODE,
  MAX_LANGUAGE_NAME,
  MAX_LANGUAGE_STRING,
  MAX_LANGUAGE_STRINGS,
  MAX_PLAYER_LANGUAGES,
} from '../i18n/limits.js';
import { DAYS_COUNT } from './doctor.js';
import { DEFAULT_LANG_ROTATION, langRotationSchema } from './lang-rotation.js';

/**
 * What a paired screen may read (ADR 0005, section 2: explicit allow-list, never a spread of rows).
 * No ids of other screens/floors, no organizationId, no settings, per-entity translations of doctors/floors arrive with 4.3.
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

/** A language the screen may show: its code, display name and the strings it translated itself
 *  (known keys only; the player fills the rest from the built-in catalogue, then Ukrainian). */
export const playerLanguageSchema = z.object({
  code: z.string().max(MAX_LANGUAGE_CODE),
  name: z.string().max(MAX_LANGUAGE_NAME),
  strings: z
    .record(z.string().max(40), z.string().max(MAX_LANGUAGE_STRING))
    .refine((o) => Object.keys(o).length <= MAX_LANGUAGE_STRINGS),
});
export type PlayerLanguage = z.infer<typeof playerLanguageSchema>;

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
  /**
   * Language DATA: Ukrainian first (the fallback source of every string, even when it is not
   * shown), then the languages of the rotation. Which ones are shown, and in what order, is
   * `langRotation`.
   */
  languages: z.array(playerLanguageSchema).max(MAX_PLAYER_LANGUAGES).default([]),
  /** Languages the board shows in turn (enabled ones only, never empty) and the switch interval. */
  langRotation: langRotationSchema.default({
    langs: [...DEFAULT_LANG_ROTATION.langs],
    seconds: DEFAULT_LANG_ROTATION.seconds,
  }),
});
export type PlayerState = z.infer<typeof playerStateSchema>;
