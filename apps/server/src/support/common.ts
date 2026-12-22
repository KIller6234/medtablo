// What the cabinet routes and the platform routes of the support share (ADR 0047): the status
// rule, the limits and the shape of what is sent out. No Fastify here, so it is tested on its own.
import { SUPPORT_LIMITS, type SupportAttachmentInfo, type SupportStatus } from '@medtablo/shared';
import { AppError } from '../http-errors.js';
import type { PreparedAttachment } from './attachments.js';

/** A bounded body: three files of 2 MiB as base64 (4/3 of their size) and the text around them. */
export const SUPPORT_BODY_LIMIT =
  Math.ceil((SUPPORT_LIMITS.attachment.maxBytes * SUPPORT_LIMITS.attachment.perMessage) / 3) * 4 +
  64 * 1024;

export const HOUR_MS = 60 * 60_000;

/** The new status after a message of the clinic: a request that waited for the clinic is being worked on, a resolved one is reopened. */
export function statusAfterClientMessage(status: SupportStatus): SupportStatus {
  switch (status) {
    case 'waiting_client':
      return 'in_progress';
    case 'resolved':
      return 'new';
    default:
      return status;
  }
}

export const rateLimited = () =>
  new AppError(
    429,
    'support_rate_limited',
    'Забагато звернень або повідомлень за останню годину. Спробуйте пізніше',
  );

export const openLimit = () =>
  new AppError(
    429,
    'support_open_limit',
    `Забагато відкритих звернень (не більше ${SUPPORT_LIMITS.openPerOrg}). Дочекайтеся відповіді на попередні`,
  );

export const totalLimit = () =>
  new AppError(
    429,
    'support_total_limit',
    `У закладі вже ${SUPPORT_LIMITS.totalPerOrg} звернень. Нові поки що не приймаються: напишіть у наявне звернення або зверніться до нас іншим способом`,
  );

export const ticketFull = () =>
  new AppError(
    400,
    'support_ticket_full',
    `У зверненні вже ${SUPPORT_LIMITS.messagesPerTicket} повідомлень: створіть нове звернення`,
  );

/** The files of one clinic together must stay under the quota; `used` is the sum before this message. */
export function assertQuota(used: number, files: readonly PreparedAttachment[]): void {
  const adding = files.reduce((sum, f) => sum + f.bytes, 0);
  if (used + adding > SUPPORT_LIMITS.attachment.orgBytes) {
    throw new AppError(
      413,
      'support_quota',
      'Вичерпано обсяг файлів у зверненнях закладу (50 МБ). Надішліть повідомлення без файлів',
    );
  }
}

export function assertMessageRoom(messageCount: number): void {
  if (messageCount >= SUPPORT_LIMITS.messagesPerTicket) throw ticketFull();
}

interface AttachmentRow {
  id: string;
  name: string;
  mime: string;
  bytes: number;
}
export const attachmentView = (a: AttachmentRow): SupportAttachmentInfo => ({
  id: a.id,
  name: a.name,
  mime: a.mime,
  bytes: a.bytes,
});

/** Columns of an attachment that are safe to list: never the bytes. */
export const ATTACHMENT_INFO = { id: true, name: true, mime: true, bytes: true } as const;
