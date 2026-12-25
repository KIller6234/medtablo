import { z } from 'zod';
import { nfc, UNSAFE_TEXT_ERROR, UNSAFE_TEXT_RE } from './text.js';

/** Screens and pairing (task 2.5, ADR 0005): limits shared by the server, the admin and the player. */
export const SCREEN_LIMITS = {
  nameMax: 80,
  perOrganization: 200,
  codeLength: 6,
  /** Absolute lifetime of a pairing code. */
  pairTtlMs: 10 * 60_000,
  /** A screen is online while its last heartbeat is at most this old. */
  onlineWindowMs: 90_000,
  heartbeatIntervalMs: 30_000,
  /** How often an unpaired player asks for the pairing status, seconds. */
  pairPollSec: 5,
  /** Upper bound of `stateAgeSec` in a heartbeat (24 h of offline cache). */
  stateAgeMaxSec: 86_400,
  versionMax: 32,
  groupNameMax: 60,
  groupsPerOrganization: 100,
} as const;

export const pairCodeSchema = z.string().regex(/^\d{6}$/, 'Код — 6 цифр');
export const clientKindSchema = z.enum(['browser', 'android']);
export type ClientKind = z.infer<typeof clientKindSchema>;
export const playerVersionSchema = z
  .string()
  .min(1)
  .max(SCREEN_LIMITS.versionMax)
  .regex(/^[A-Za-z0-9._+-]+$/);
export const screenModeSchema = z.enum(['schedule', 'alert', 'clear', 'stale']);
export type ScreenMode = z.infer<typeof screenModeSchema>;
export const screenStatusSchema = z.enum(['online', 'offline', 'never']);
export type ScreenStatus = z.infer<typeof screenStatusSchema>;

/** Player (unauthenticated) asks for a code; the hints are untrusted display data only. */
export const pairRequestSchema = z
  .object({ client: clientKindSchema, v: playerVersionSchema })
  .strict();
export type PairRequest = z.infer<typeof pairRequestSchema>;

export const pairRequestResponseSchema = z.object({
  code: pairCodeSchema,
  token: z.string(),
  expiresAt: z.string(),
  pollSec: z.number().int().positive(),
});
export type PairRequestResponse = z.infer<typeof pairRequestResponseSchema>;

export const pairStatusResponseSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('pending'), code: pairCodeSchema, expiresAt: z.string() }),
  z.object({
    status: z.literal('paired'),
    screen: z.object({ id: z.string(), name: z.string(), floorId: z.string().nullable() }),
  }),
  z.object({ status: z.literal('unknown') }),
]);
export type PairStatusResponse = z.infer<typeof pairStatusResponseSchema>;

export const heartbeatSchema = z
  .object({
    v: playerVersionSchema,
    mode: screenModeSchema,
    client: clientKindSchema,
    /** Version of the Android app, from its user agent. Older apps and browsers send nothing. */
    appVersion: playerVersionSchema.optional(),
    stateAgeSec: z.number().int().min(0).max(SCREEN_LIMITS.stateAgeMaxSec).optional(),
  })
  .strict();
export type Heartbeat = z.infer<typeof heartbeatSchema>;

export const heartbeatResponseSchema = z.object({ serverTime: z.string() });

export const screenNameSchema = nfc(
  z
    .string()
    .trim()
    .min(1, 'Вкажіть назву екрана')
    .max(SCREEN_LIMITS.nameMax)
    .refine((v) => !UNSAFE_TEXT_RE.test(v), { message: UNSAFE_TEXT_ERROR }),
);
const floorId = z.string().min(1).max(64).nullable();

/** Screen as the admin API returns it (never the token, its hash or the organization). */
export const screenSchema = z.object({
  id: z.string(),
  name: z.string(),
  floorId: z.string().nullable(),
  /** false after an admin unpaired it: the row stays, no device holds a token for it. */
  paired: z.boolean(),
  status: screenStatusSchema,
  lastSeenAt: z.string().nullable(),
  mode: screenModeSchema.nullable(),
  playerVersion: z.string().nullable(),
  client: clientKindSchema.nullable(),
  appVersion: z.string().nullable(),
  groupId: z.string().nullable(),
  /** Which board the screen draws and, for an education screen, its group (ADR 0051). Absent = medical. */
  template: z.enum(['medical', 'education', 'sport', 'culture', 'transport']).optional(),
  eduGroupId: z.string().nullable().optional(),
  /** An education screen of a university that shows every corpus the access covers (ADR 0056). */
  eduAllBranches: z.boolean().optional(),
  /** The venue of a sport screen (ADR 0052); null = all venues. */
  sportVenueId: z.string().nullable().optional(),
  /** The hall of a culture screen (ADR 0053); null = all halls. */
  cultureVenueId: z.string().nullable().optional(),
  /** The stop of a transport screen (ADR 0054); null = all stops. */
  transportStopId: z.string().nullable().optional(),
  createdAt: z.string(),
});
export type Screen = z.infer<typeof screenSchema>;

export const screenListResponseSchema = z.object({
  items: z.array(screenSchema),
  serverTime: z.string(),
});
export type ScreenListResponse = z.infer<typeof screenListResponseSchema>;

export const screenPairPreviewSchema = z.object({ code: pairCodeSchema }).strict();
export const screenPairPreviewResponseSchema = z.object({
  ageSec: z.number().int().min(0),
  expiresAt: z.string(),
  client: clientKindSchema,
  playerVersion: z.string(),
  sameNetwork: z.boolean(),
});
export type ScreenPairPreview = z.infer<typeof screenPairPreviewResponseSchema>;

export const screenPairSchema = z
  .object({ code: pairCodeSchema, name: screenNameSchema, floorId })
  .strict();
export type ScreenPair = z.input<typeof screenPairSchema>;

export const screenPatchSchema = z
  .object({
    name: screenNameSchema,
    floorId,
    template: z.enum(['medical', 'education', 'sport', 'culture', 'transport']),
    eduGroupId: z.string().min(1).max(64).nullable(),
    eduAllBranches: z.boolean(),
    sportVenueId: z.string().min(1).max(64).nullable(),
    cultureVenueId: z.string().min(1).max(64).nullable(),
    transportStopId: z.string().min(1).max(64).nullable(),
  })
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Немає полів для зміни' });
export type ScreenPatch = z.input<typeof screenPatchSchema>;

/** Screen groups (P3.9): a name only. */
export const screenGroupNameSchema = nfc(
  z
    .string()
    .trim()
    .min(1, 'Вкажіть назву групи')
    .max(SCREEN_LIMITS.groupNameMax)
    .refine((v) => !UNSAFE_TEXT_RE.test(v), { message: UNSAFE_TEXT_ERROR }),
);
export const screenGroupBodySchema = z.object({ name: screenGroupNameSchema }).strict();
export const screenGroupSchema = z.object({ id: z.string(), name: z.string() });
export type ScreenGroup = z.infer<typeof screenGroupSchema>;
export const screenGroupListResponseSchema = z.object({
  items: z.array(screenGroupSchema),
  /** false: a viewer, or an account limited to branches (groups are shared by the whole clinic). */
  canManage: z.boolean(),
});
export type ScreenGroupList = z.infer<typeof screenGroupListResponseSchema>;

/** Bulk actions: all the listed screens or none. */
const screenIds = z.array(z.string().min(1).max(64)).min(1).max(SCREEN_LIMITS.perOrganization);
export const screenBulkFloorSchema = z.object({ ids: screenIds, floorId }).strict();
export const screenBulkGroupSchema = z
  .object({ ids: screenIds, groupId: z.string().min(1).max(64).nullable() })
  .strict();
export const screenBulkUnpairSchema = z.object({ ids: screenIds }).strict();
export const screenBulkResponseSchema = z.object({ changed: z.number().int().min(0) });

/** The boards a screen can draw and the product each one belongs to (the code of the product is the name of the template). */
export const SCREEN_TEMPLATES = ['medical', 'education', 'sport', 'culture', 'transport'] as const;
export type ScreenTemplate = (typeof SCREEN_TEMPLATES)[number];

/**
 * The product whose access decides the state of a screen, e.g. whether its alerts are off after the access ended
 * (ADR 0021, 0056). An unknown template (a row from a newer version) is the medical board, as it always was.
 */
export function productOfTemplate(template: string | null | undefined): ScreenTemplate {
  return (SCREEN_TEMPLATES as readonly string[]).includes(template ?? '')
    ? (template as ScreenTemplate)
    : 'medical';
}
