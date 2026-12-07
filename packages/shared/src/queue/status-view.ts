// What the admin sees of the queue poller and of a manual check (task 7.1): error KINDS and numbers
// only, never the text of the answer, the URL's query or the key.
import { z } from 'zod';

export const QUEUE_ERROR_KINDS = [
  'not_configured', // disabled / no address
  'blocked_url', // the address (or its DNS answer) is not allowed
  'key_unreadable', // the stored key cannot be decrypted (the server secret changed)
  'unauthorized',
  'forbidden',
  'rate_limited',
  'http_error',
  'redirect', // 3xx: never followed
  'timeout',
  'network',
  'too_large',
  'not_json', // wrong content type / encoding / unparsable body
  'bad_shape', // JSON, but no list at the configured path
  'throttled', // our own limit of requests per minute
] as const;
export type QueueErrorKind = (typeof QUEUE_ERROR_KINDS)[number];

const errorSchema = z.object({
  kind: z.enum(QUEUE_ERROR_KINDS),
  httpStatus: z.number().int().optional(),
  retryAfterSec: z.number().optional(),
  at: z.string(),
});

export const queueStatusViewSchema = z.object({
  /** off = disabled; starting = enabled, not polled yet; ok; degraded = errors, calls still held; down = no data. */
  status: z.enum(['off', 'starting', 'ok', 'degraded', 'down']),
  consecutiveErrors: z.number().int().min(0),
  lastError: errorSchema.nullable(),
  lastSuccessAt: z.string().nullable(),
  nextAttemptAt: z.string().nullable(),
  /** Number of calls the boards of the whole organization get now (all floors). */
  callsCount: z.number().int().min(0),
  skipped: z.number().int().min(0),
  serverTime: z.string(),
});
export type QueueStatusView = z.infer<typeof queueStatusViewSchema>;

export const queueCheckViewSchema = z.object({
  ok: z.boolean(),
  durationMs: z.number().int().min(0),
  httpStatus: z.number().int().optional(),
  error: z
    .object({ kind: z.enum(QUEUE_ERROR_KINDS), retryAfterSec: z.number().optional() })
    .nullable(),
  rawCount: z.number().int().min(0),
  skipped: z.number().int().min(0),
  fieldsSeen: z.array(z.string().max(40)).max(20),
  calls: z.array(z.object({ ticket: z.string(), cabinet: z.string() })).max(20),
});
export type QueueCheckView = z.infer<typeof queueCheckViewSchema>;
