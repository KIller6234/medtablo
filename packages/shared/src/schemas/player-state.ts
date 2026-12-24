import { z } from 'zod';
import { HEX_COLOR_RE } from '../appearance/contrast.js';
import {
  MAX_LANGUAGE_CODE,
  MAX_LANGUAGE_NAME,
  MAX_LANGUAGE_STRING,
  MAX_LANGUAGE_STRINGS,
  MAX_PLAYER_LANGUAGES,
} from '../i18n/limits.js';
import { playerAlertSchema } from '../alerts/player-alert.js';
import { playerQueueSchema } from '../queue/player-queue.js';
import { boardViewSchema } from './board-view.js';
import { boardBrandStateSchema } from './board-brand.js';
import { DEFAULT_THEME, ORGANIZATION_LIMITS, themeSchema } from './appearance.js';
import { DAYS_COUNT, DOCTOR_LIMITS } from './doctor.js';
import { FLOOR_LIMITS } from './floor.js';
import { logoUrlSchema } from './logo.js';
import { playerEmbedSchema } from './embed.js';
import { playerTickerSchema } from './ticker.js';
import { DEFAULT_LANG_ROTATION, langRotationSchema } from './lang-rotation.js';

/**
 * What a paired screen may read (ADR 0005, section 2: explicit allow-list, never a spread of rows).
 * No ids of other screens/floors, no organizationId, no settings.
 */

/**
 * Translations that travel with an entity (4.3d, ADR 0011 amendment): `tr[lang][field]`, only for
 * the languages of the screen's rotation, only non-empty fields, omitted when there is none. The
 * shape is the one `localized()` reads. Limits are twice the write limits (UTF-16 units versus
 * code points) so that a legal value can never fail the whole state.
 */
const trText = (max: number) => z.string().max(max * 2);
const trLangs = <T extends z.ZodTypeAny>(fields: T) =>
  z
    .record(z.string().max(MAX_LANGUAGE_CODE), fields)
    .refine((o) => Object.keys(o).length <= MAX_PLAYER_LANGUAGES);
export const doctorTrSchema = trLangs(
  z.object({
    spec: trText(DOCTOR_LIMITS.spec).optional(),
    name: trText(DOCTOR_LIMITS.name).optional(),
    note: trText(DOCTOR_LIMITS.note).optional(),
  }),
);
export const floorTrSchema = trLangs(
  z.object({
    name: trText(FLOOR_LIMITS.name).optional(),
    shelter: trText(FLOOR_LIMITS.shelter).optional(),
  }),
);
export const organizationTrSchema = trLangs(
  z.object({
    name: trText(ORGANIZATION_LIMITS.name).optional(),
    subtitle: trText(ORGANIZATION_LIMITS.subtitle).optional(),
  }),
);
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
  /** Translations of spec/name/note; absent = none (also a state cached before 4.3d). */
  tr: doctorTrSchema.optional(),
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

/**
 * Support contact of the platform for the closed screen (R1.2). Public text from the server
 * configuration; each part optional, at least one when the object exists.
 */
export const supportContactSchema = z
  .object({ email: z.string().max(254).optional(), phone: z.string().max(40).optional() })
  .refine((v) => Boolean(v.email || v.phone));
export type SupportContact = z.infer<typeof supportContactSchema>;

export const playerStateSchema = z.object({
  serverTime: z.string(),
  organization: z.object({
    name: z.string(),
    subtitle: z.string(),
    /** `/api/player/logo/<sha256>` or null; anything else (an old cached state) is shown as no logo. */
    logoUrl: logoUrlSchema.nullable().catch(null),
    tr: organizationTrSchema.optional(),
    /**
     * Brand colour of the clinic for the board header. Optional: absent when not set, in a state
     * cached by an older build, or malformed (the theme colours are used then).
     */
    brandColor: z.string().regex(HEX_COLOR_RE).optional().catch(undefined),
    /** Background and footer of the board (P2.14, ADR 0045); absent = the plain theme. Never shown during an alert. */
    board: boardBrandStateSchema.optional().catch(undefined),
  }),
  /** The floor this screen is bound to; null = all floors. */
  floor: z
    .object({
      number: z.number().int(),
      name: z.string(),
      /**
       * Address of the nearest shelter in Ukrainian (the alert screen, 6.4); line breaks kept.
       * Optional: a state from an older server/cache has none (the alert screen shows a fallback).
       */
      shelter: z
        .string()
        .max(FLOOR_LIMITS.shelter * 2)
        .optional(),
      tr: floorTrSchema.optional(),
    })
    .nullable(),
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
  /**
   * Air-raid alert (6.1). Optional: a state cached by an older build, or a test double, has none
   * (= no alert, no data). A malformed block is dropped, never fails the schedule.
   */
  alert: playerAlertSchema.optional().catch(undefined),
  /**
   * Queue calls (7.2, ADR 0014), already filtered for this screen's floor. Optional: absent when the
   * queue is not enabled, and a malformed block is dropped, never fails the schedule.
   */
  queue: playerQueueSchema.optional().catch(undefined),
  /**
   * The access of the clinic is closed (ДП-4): the board shows "access ended" instead of the
   * schedule. Present only as `true`; anything else (or absent) is an open access.
   */
  closed: z.literal(true).optional().catch(undefined),
  /** Who to call when `closed`; absent = not configured (the text names the platform administrator). */
  support: supportContactSchema.optional().catch(undefined),
  /**
   * Moving line at the bottom (task D1). Absent when off, empty or the access is closed; a
   * malformed block (or a state from an older server) is dropped, never fails the schedule.
   */
  ticker: playerTickerSchema.optional().catch(undefined),
  /**
   * The block with a foreign page (ADR 0029). Absent when off, empty, hostile, or the access is closed;
   * a malformed block (or a state from an older server) is dropped, never fails the schedule.
   */
  embed: playerEmbedSchema.optional().catch(undefined),
  /**
   * Nightly reload of the board (R1.8b). Present only as `false` (switched off by the admin);
   * absent or anything else = on.
   */
  nightReload: z.literal(false).optional().catch(undefined),
  /**
   * Timetable of the education board (ADR 0051). Present only on a screen with `template = education`;
   * it is checked by `playerEduSchema` inside the lazy chunk of the education board, so the main bundle carries no
   * schema of it; a malformed block shows a short message there, never the medical board.
   */
  edu: z.unknown().optional(),
  /** The same for the sport board (ADR 0052), checked by `playerSportSchema` in its lazy chunk. */
  sport: z.unknown().optional(),
  /** The same for the culture board (ADR 0053), checked by `playerCultureSchema` in its lazy chunk. */
  culture: z.unknown().optional(),
  /** The same for the departures board (ADR 0054), checked by `playerTransportSchema` in its lazy chunk. */
  transport: z.unknown().optional(),
  /** Rows per page and flip period (R1.7). Present only when the admin saved it (even 7 / 10): then it is the cap. */
  boardView: boardViewSchema.optional().catch(undefined),
  /**
   * Shelters of every floor, for a screen bound to no floor (R1.7): the alert screen lists them.
   * Only on such a screen (a floor screen gets its own `floor.shelter`); absent when the access is
   * closed. Ordered by floor number.
   */
  shelters: z
    .array(
      z.object({
        number: z.number().int(),
        name: z.string().max(FLOOR_LIMITS.name).optional(),
        shelter: z.string().max(FLOOR_LIMITS.shelter * 2),
        tr: floorTrSchema.optional(),
      }),
    )
    .max(FLOOR_LIMITS.perOrganization)
    .optional()
    .catch(undefined),
});
export type PlayerState = z.infer<typeof playerStateSchema>;
