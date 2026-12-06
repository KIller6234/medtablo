// What the admin sees of the alert service (task 6.2): a trimmed, secret-free view of
// `app.alerts.statusFor(orgId)`. No token, no upstream text: only the error kind and numbers.
import { z } from 'zod';
import { ALERT_LEVELS } from './level.js';

export const ALERT_API_STATUSES = [
  'starting',
  'no_token',
  'idle',
  'ok',
  'degraded',
  'no_data',
] as const;
export type AlertApiStatus = (typeof ALERT_API_STATUSES)[number];

export const ALERT_ERROR_KINDS = [
  'unauthorized',
  'forbidden',
  'rate_limited',
  'http_error',
  'timeout',
  'network',
  'bad_response',
  'bad_request',
] as const;
export type AlertErrorKind = (typeof ALERT_ERROR_KINDS)[number];

export const alertStatusViewSchema = z.object({
  status: z.enum(ALERT_API_STATUSES),
  hasData: z.boolean(),
  consecutiveErrors: z.number().int().min(0),
  lastError: z
    .object({
      kind: z.enum(ALERT_ERROR_KINDS),
      httpStatus: z.number().int().optional(),
      retryAfterSec: z.number().optional(),
      scope: z.enum(['oblasts', 'hromada']),
      at: z.string(),
    })
    .nullable(),
  lastSuccessAt: z.string().nullable(),
  nextAttemptAt: z.string().nullable(),
  /** The alert this organization's boards show right now. */
  /** null = no hromada configured; false = configured but no trusted answer (the oblast decides). */
  hromadaFresh: z.boolean().nullable(),
  level: z.enum(ALERT_LEVELS),
  source: z.enum(['api', 'test']),
  /**
   * For the map preview (6.3). Optional so an older server still parses: the same 27 characters
   * the boards get (null = no data) and the organization's oblast (null = not configured).
   */
  map: z
    .string()
    .regex(/^[RYPN]{27}$/)
    .nullable()
    .optional(),
  oblast: z.number().int().min(0).max(26).nullable().optional(),
  /** ISO time the running test alert ends by itself (6.6); null/absent = no test running. */
  testActiveUntil: z.string().nullable().optional(),
  /** Level of the running test (it may be hidden by a more severe real alert); null = none. */
  testLevel: z.enum(['yellow', 'red']).nullable().optional(),
  /** Server clock (ISO): the admin measures the test countdown against it, not its own clock. */
  serverTime: z.string().optional(),
});
export type AlertStatusView = z.infer<typeof alertStatusViewSchema>;

/** GET/PUT body of the settings: `hromadaUid` is `null` when none (the write also takes `''`). */
export const alertSettingsViewSchema = z.object({
  oblast: z.number().int().min(0).max(26).nullable(),
  hromadaUid: z.string().nullable(),
  partialAsYellow: z.boolean(),
  siren: z.boolean(),
  showMap: z.boolean().default(true),
});
/** Body of POST /api/settings/alerts/test: "off" is the «Відбій» of the test mode. */
export const alertTestBodySchema = z.object({ mode: z.enum(['yellow', 'red', 'off']) }).strict();
export type AlertTestBody = z.infer<typeof alertTestBodySchema>;

/** Answer of the test route. */
export const alertTestViewSchema = z.object({
  level: z.enum(ALERT_LEVELS),
  source: z.enum(['api', 'test']),
  testActiveUntil: z.string().nullable(),
});
export type AlertTestView = z.infer<typeof alertTestViewSchema>;

export type AlertSettingsView = z.infer<typeof alertSettingsViewSchema>;
