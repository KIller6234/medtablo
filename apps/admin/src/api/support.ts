import {
  supportTicketDetailSchema,
  supportTicketListSchema,
  type SupportAttachmentInput,
  type SupportCategory,
  type SupportTicketDetail,
  type SupportTicketList,
} from '@medtablo/shared';
import { z } from 'zod';
import { request } from './client.js';

export const listTickets = (signal?: AbortSignal): Promise<SupportTicketList> =>
  request('GET', '/api/support/tickets', {
    schema: supportTicketListSchema,
    ...(signal ? { signal } : {}),
  });

export const getTicket = (id: string, signal?: AbortSignal): Promise<SupportTicketDetail> =>
  request('GET', `/api/support/tickets/${encodeURIComponent(id)}`, {
    schema: supportTicketDetailSchema,
    ...(signal ? { signal } : {}),
  });

export const createTicket = (body: {
  subject: string;
  category: SupportCategory;
  body: string;
  attachments: SupportAttachmentInput[];
}): Promise<{ id: string }> =>
  request('POST', '/api/support/tickets', { body, schema: z.object({ id: z.string() }) });

export const sendMessage = (
  id: string,
  body: { body: string; attachments: SupportAttachmentInput[] },
): Promise<{ status: string }> =>
  request('POST', `/api/support/tickets/${encodeURIComponent(id)}/messages`, {
    body,
    schema: z.object({ status: z.string() }),
  });

/** A file is a plain link: the browser downloads it with the session cookie. */
export const attachmentUrl = (id: string): string =>
  `/api/support/attachments/${encodeURIComponent(id)}`;
