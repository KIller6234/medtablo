// The dashboard API (server: apps/server/src/platform/dashboard). Read only. A block that failed
// on the server arrives as null and is named in `failed`; the owner alone gets `events`.
import { z } from 'zod';
import { request } from './client.js';

const STATUSES = ['trial', 'active', 'past_due', 'suspended', 'closed'] as const;
export type AccessStatus = (typeof STATUSES)[number];
export const ACCESS_STATUSES = STATUSES;

const schema = z.object({
  generatedAt: z.string(),
  today: z.string(),
  failed: z.array(z.string()),
  clients: z
    .object({
      total: z.number(),
      withoutAccess: z.number(),
      byStatus: z.object({
        trial: z.number(),
        active: z.number(),
        past_due: z.number(),
        suspended: z.number(),
        closed: z.number(),
      }),
    })
    .nullable(),
  expiring: z
    .object({
      within7: z.number(),
      within30: z.number(),
      items: z.array(
        z.object({
          clientId: z.string(),
          client: z.string(),
          product: z.string(),
          status: z.enum(STATUSES),
          endsOn: z.string(),
          daysLeft: z.number(),
        }),
      ),
    })
    .nullable(),
  screens: z.object({ paired: z.number(), online: z.number(), offline: z.number() }).nullable(),
  services: z
    .object({
      db: z.enum(['ok', 'down']),
      accessStatusJob: z.object({
        enabled: z.boolean(),
        stale: z.boolean(),
        lastSuccessAt: z.string().nullable(),
      }),
      alerts: z.object({
        status: z.string(),
        problem: z.boolean(),
        lastSuccessAt: z.string().nullable(),
      }),
      problems: z.array(z.string()),
    })
    .nullable(),
  events: z
    .object({
      items: z.array(
        z.object({
          id: z.string(),
          at: z.string(),
          actor: z.string(),
          actorType: z.enum(['platform', 'partner', 'client', 'system']),
          action: z.string(),
          reason: z.string().nullable(),
          client: z.object({ id: z.string(), name: z.string() }).nullable(),
        }),
      ),
    })
    .nullable()
    .optional(),
});
export type Dashboard = z.infer<typeof schema>;

export const loadDashboard = (signal: AbortSignal) =>
  request('GET', '/api/platform/dashboard', { schema, signal });
