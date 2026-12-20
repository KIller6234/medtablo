// The global screens list API (server: apps/server/src/platform/screens).
import { z } from 'zod';
import { request } from './client.js';

const named = z.object({ id: z.string(), name: z.string() });

const listSchema = z.object({
  /** The owner only; the server checks the role again on the change itself. */
  canUnpair: z.boolean().default(false),
  total: z.number(),
  page: z.number(),
  pageSize: z.number(),
  items: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      client: named,
      branch: z.string().nullable(),
      floor: z.object({ number: z.number(), name: z.string() }).nullable(),
      status: z.enum(['online', 'offline', 'never', 'unpaired']),
      /** Kind of the last heartbeat this server process saw; null when it is not known. */
      device: z.enum(['browser', 'android']).nullable().default(null),
      appVersion: z.string().nullable().default(null),
      lastSeenAt: z.string().nullable(),
    }),
  ),
});
export type ScreenList = z.infer<typeof listSchema>;

export const listScreens = (query: URLSearchParams, signal: AbortSignal) =>
  request('GET', `/api/platform/screens?${query}`, { schema: listSchema, signal });

export const screenClients = (signal: AbortSignal) =>
  request('GET', '/api/platform/screens/clients', {
    schema: z.object({ items: z.array(named) }),
    signal,
  });

const unpairSchema = z.object({
  id: z.string(),
  status: z.literal('unpaired'),
  changed: z.boolean(),
});

export const unpairScreen = (id: string, reason: string) =>
  request('POST', `/api/platform/screens/${encodeURIComponent(id)}/unpair`, {
    body: { reason },
    schema: unpairSchema,
  });
