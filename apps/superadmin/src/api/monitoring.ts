// The monitoring snapshot (server: apps/server/src/monitoring). Counts, states and timestamps only;
// the server sends no path, no error text and no token, and this schema names no such field.
import { z } from 'zod';
import { request } from './client.js';

const schema = z.object({
  time: z.string(),
  db: z.enum(['ok', 'down']),
  accessStatusJob: z.object({
    enabled: z.boolean(),
    stale: z.boolean(),
    lastSuccessAt: z.string().nullable(),
  }),
  alerts: z.object({
    status: z.string(),
    problem: z.boolean(),
    consecutiveErrors: z.number(),
    lastErrorKind: z.string().nullable(),
    lastSuccessAt: z.string().nullable(),
  }),
  screens: z.object({ paired: z.number(), online: z.number(), offline: z.number() }).nullable(),
  disk: z.object({
    status: z.enum(['ok', 'low', 'unknown']),
    freePercent: z.number().nullable(),
    freeGb: z.number().nullable(),
  }),
  backup: z.object({
    status: z.enum(['ok', 'stale', 'unknown']),
    ageHours: z.number().nullable(),
  }),
  notifications: z.object({ channel: z.enum(['telegram', 'console', 'off']) }),
  /** Codes, not texts; a code of a newer server is shown with a general message. */
  problems: z.array(z.string()),
});
export type Monitoring = z.infer<typeof schema>;

export const loadMonitoring = (signal: AbortSignal) =>
  request('GET', '/api/platform/monitoring', { schema, signal });
