// The read-only API key of an organization (P6.7, ADR 0043). Used by the server (cabinet routes, the
// public schedule) and the cabinet tab.
import { z } from 'zod';

export const API_KEY_LIMITS = {
  /** Active keys per organization. */
  keys: 3,
  label: 80,
} as const;

/** `mtk_` + 43 base64url characters = 256 random bits. Anything else is refused before any lookup. */
export const API_KEY_RE = /^mtk_[A-Za-z0-9_-]{43}$/;
/** What the cabinet and the journal show of a key: `mtk_` and 4 more characters. */
export const API_KEY_PREFIX_LEN = 8;

export const apiKeyCreateSchema = z.strictObject({
  label: z.string().trim().max(API_KEY_LIMITS.label).default(''),
});
export type ApiKeyCreate = z.input<typeof apiKeyCreateSchema>;

export const apiKeyViewSchema = z.object({
  id: z.string(),
  prefix: z.string(),
  label: z.string(),
  createdAt: z.string(),
  lastUsedAt: z.string().nullable(),
});
export type ApiKeyView = z.infer<typeof apiKeyViewSchema>;

/** The answer to create and rotate: the only time the whole key leaves the server. */
export const apiKeyIssuedSchema = apiKeyViewSchema.extend({ key: z.string().regex(API_KEY_RE) });
export type ApiKeyIssued = z.infer<typeof apiKeyIssuedSchema>;

export const apiKeySettingsSchema = z.object({
  /** Origin of the examples (`PUBLIC_URL`); null = not configured. */
  origin: z.string().nullable(),
  keys: z.array(apiKeyViewSchema),
});
export type ApiKeySettings = z.infer<typeof apiKeySettingsSchema>;

const translatedFloor = z.strictObject({ name: z.string().optional() });
const translated = z.strictObject({
  spec: z.string().optional(),
  name: z.string().optional(),
});

/**
 * `GET /api/public/v1/schedule`. Strict on purpose: a new field is a conscious decision. No ids of any
 * kind; only what the board already shows (no note: it is free text, ADR 0043).
 */
export const publicScheduleSchema = z.strictObject({
  organization: z.strictObject({
    name: z.string(),
    translations: z.record(z.string(), z.string()),
  }),
  /** Access suspended: the last schedule is served, it may be out of date. */
  stale: z.boolean(),
  /** ISO time of the answer. */
  generatedAt: z.string(),
  branches: z.array(
    z.strictObject({
      name: z.string(),
      floors: z.array(
        z.strictObject({
          number: z.number().int().nullable(),
          name: z.string(),
          translations: z.record(z.string(), translatedFloor),
          doctors: z.array(
            z.strictObject({
              spec: z.string(),
              name: z.string(),
              cabinet: z.string(),
              /** Monday to Friday; an empty string = no appointments that day. */
              hours: z.array(z.string()).length(5),
              off: z.boolean(),
              /** Other languages, only the fields that have a translation. */
              translations: z.record(z.string(), translated),
            }),
          ),
        }),
      ),
    }),
  ),
});
export type PublicSchedule = z.infer<typeof publicScheduleSchema>;
