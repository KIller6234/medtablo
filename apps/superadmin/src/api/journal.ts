// The platform journal API (server: apps/server/src/platform/journal). Read only.
import { z } from 'zod';
import { request } from './client.js';

const named = z.object({ id: z.string(), name: z.string() });
const values = z.record(z.string(), z.unknown()).nullable();

const listSchema = z.object({
  total: z.number(),
  page: z.number(),
  pageSize: z.number(),
  items: z.array(
    z.object({
      id: z.string(),
      at: z.string(),
      actor: z.string(),
      actorType: z.enum(['platform', 'partner', 'client', 'system']),
      impersonatedBy: z.string().nullable(),
      action: z.string(),
      client: named.nullable(),
      reason: z.string().nullable(),
      before: values,
      after: values,
      details: values,
    }),
  ),
});
export type JournalList = z.infer<typeof listSchema>;
export type JournalRow = JournalList['items'][number];

export const listJournal = (query: URLSearchParams, signal: AbortSignal) =>
  request('GET', `/api/platform/journal?${query}`, { schema: listSchema, signal });

export const journalOptions = (signal: AbortSignal) =>
  request('GET', '/api/platform/journal/options', {
    schema: z.object({ actions: z.array(z.string()), clients: z.array(named) }),
    signal,
  });
