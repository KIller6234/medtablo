// The support queue and the knowledge base (server: apps/server/src/platform/support, platform/kb).
import {
  kbPlatformArticleSchema,
  kbPlatformListSchema,
  platformTicketDetailSchema,
  platformTicketListSchema,
  type KbArticleInput,
  type KbPlatformArticle,
  type PlatformTicketDetail,
  type PlatformTicketList,
  type SupportAttachmentInput,
  type SupportStatus,
} from '@medtablo/shared';
import { z } from 'zod';
import { request } from './client.js';

const clientsSchema = z.object({ items: z.array(z.object({ id: z.string(), name: z.string() })) });

export const listTickets = (
  query: URLSearchParams,
  signal: AbortSignal,
): Promise<PlatformTicketList> =>
  request('GET', `/api/platform/support/tickets?${query}`, {
    schema: platformTicketListSchema,
    signal,
  });

export const ticketClients = (signal: AbortSignal) =>
  request('GET', '/api/platform/support/clients', { schema: clientsSchema, signal });

export const getTicket = (id: string, signal: AbortSignal): Promise<PlatformTicketDetail> =>
  request('GET', `/api/platform/support/tickets/${encodeURIComponent(id)}`, {
    schema: platformTicketDetailSchema,
    signal,
  });

const replySchema = z.object({
  status: z.string(),
  mail: z.enum(['sent', 'none', 'failed']),
});
export type ReplyResult = z.infer<typeof replySchema>;

export const replyToTicket = (
  id: string,
  body: {
    body: string;
    status: Exclude<SupportStatus, 'new'>;
    attachments: SupportAttachmentInput[];
  },
): Promise<ReplyResult> =>
  request('POST', `/api/platform/support/tickets/${encodeURIComponent(id)}/reply`, {
    body,
    schema: replySchema,
  });

export const setTicketStatus = (id: string, status: Exclude<SupportStatus, 'new'>) =>
  request('PATCH', `/api/platform/support/tickets/${encodeURIComponent(id)}`, {
    body: { status },
    schema: z.object({ status: z.string(), changed: z.boolean() }),
  });

export const addNote = (id: string, body: string) =>
  request('POST', `/api/platform/support/tickets/${encodeURIComponent(id)}/notes`, {
    body: { body },
    schema: z.object({ id: z.string() }),
  });

/** A file is a plain link: the browser downloads it with the session cookie. */
export const attachmentUrl = (id: string): string =>
  `/api/platform/support/attachments/${encodeURIComponent(id)}`;

export const listArticles = (signal: AbortSignal): Promise<KbPlatformArticle[]> =>
  request('GET', '/api/platform/kb/articles', { schema: kbPlatformListSchema, signal }).then(
    (r) => r.items,
  );

export const saveArticle = (id: string | null, body: KbArticleInput): Promise<KbPlatformArticle> =>
  id
    ? request('PUT', `/api/platform/kb/articles/${encodeURIComponent(id)}`, {
        body,
        schema: kbPlatformArticleSchema,
      })
    : request('POST', '/api/platform/kb/articles', { body, schema: kbPlatformArticleSchema });

export const deleteArticle = (id: string): Promise<undefined> =>
  request('DELETE', `/api/platform/kb/articles/${encodeURIComponent(id)}`);
