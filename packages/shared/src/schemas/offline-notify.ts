// Letters about an offline screen (КК-5, ADR 0046). Used by the server (cabinet routes, the job) and
// the cabinet tab. Channel: mail only (Telegram needs a bot token: deferred to СА-12).
import { z } from 'zod';

export const OFFLINE_NOTIFY_LIMITS = {
  thresholdMin: { min: 15, max: 240, default: 30 },
  /** Chosen recipients per organization. */
  recipients: 10,
} as const;

export const offlineNotifyInputSchema = z.strictObject({
  enabled: z.boolean(),
  thresholdMin: z
    .number()
    .int()
    .min(OFFLINE_NOTIFY_LIMITS.thresholdMin.min)
    .max(OFFLINE_NOTIFY_LIMITS.thresholdMin.max),
  recipientIds: z.array(z.string().min(1).max(64)).max(OFFLINE_NOTIFY_LIMITS.recipients),
});
export type OfflineNotifyInput = z.infer<typeof offlineNotifyInputSchema>;

export const offlineNotifyViewSchema = z.object({
  settings: offlineNotifyInputSchema,
  /** Users who can be chosen: a confirmed e-mail address. Addresses are never sent to the cabinet. */
  candidates: z.array(
    z.object({
      id: z.string(),
      login: z.string(),
      name: z.string(),
      role: z.enum(['owner', 'admin', 'editor', 'viewer']),
    }),
  ),
  /** The letters are sent at all: the server has a mail channel configured. */
  mailConfigured: z.boolean(),
});
export type OfflineNotifyView = z.infer<typeof offlineNotifyViewSchema>;
