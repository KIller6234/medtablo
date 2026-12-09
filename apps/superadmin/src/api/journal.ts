// The platform journal API (server: apps/server/src/platform/journal). Read only; the CSV export is a read too.
import { z } from 'zod';
import { t } from '../i18n/uk.js';
import { request } from './client.js';
import { ApiError } from './errors.js';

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

export interface JournalFile {
  blob: Blob;
  filename: string;
  /** The journal had more rows than one file takes: the file holds the newest ones. */
  truncated: boolean;
}

/** The CSV of the filtered journal. Same cookie session as every call; the file is read as a Blob. */
export async function exportJournal(
  filters: URLSearchParams,
  signal?: AbortSignal,
): Promise<JournalFile> {
  let res: Response;
  try {
    res = await fetch(`/api/platform/journal/export.csv?${filters}`, {
      credentials: 'same-origin',
      cache: 'no-store',
      // The server refuses an export that did not come from our own client (CSRF on a GET).
      headers: { Accept: 'text/csv', 'X-Requested-With': 'fetch' },
      ...(signal ? { signal } : {}),
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') throw e;
    throw new ApiError(0, 'network', t('common.network'));
  }
  if (!res.ok) {
    const message =
      res.status === 429
        ? t('journal.export.tooMany')
        : res.status === 403
          ? t('common.forbidden')
          : t('common.error');
    throw new ApiError(res.status, 'export_failed', message);
  }
  const day = /filename="([\w.-]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1];
  let blob: Blob;
  try {
    blob = await res.blob();
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') throw e;
    throw new ApiError(0, 'network', t('common.network'));
  }
  return {
    blob,
    filename: day ?? 'journal.csv',
    truncated: res.headers.get('X-Export-Truncated') === 'true',
  };
}
