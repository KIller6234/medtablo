// The global screens list API (server: apps/server/src/platform/screens).
import { z } from 'zod';
import { request } from './client.js';

const named = z.object({ id: z.string(), name: z.string() });

const listSchema = z.object({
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
