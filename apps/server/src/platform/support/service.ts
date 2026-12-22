// СА-8: the requests of every clinic, for the owner and the manager of the platform (ADR 0047).
// `db` is the unscoped client on purpose; every query that goes to ONE request names its id, and the
// journal row of a change is written in the same transaction (audit.ts).
import {
  SUPPORT_LIMITS,
  type PlatformTicketDetail,
  type PlatformTicketList,
  type PlatformTicketView,
  type SupportStatus,
} from '@medtablo/shared';
import type { PrismaClient } from '../../db.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { AppError } from '../../http-errors.js';
import type { PreparedAttachment } from '../../support/attachments.js';
import {
  assertMessageRoom,
  assertQuota,
  ATTACHMENT_INFO,
  attachmentView,
} from '../../support/common.js';
import { writePlatformAudit } from '../audit.js';
import type { PlatformUserView } from '../roles.js';
import type { SupportListQuery } from './schemas.js';

export const REASONS = {
  reply: 'Відповідь на звернення',
  status: 'Зміна статусу звернення',
  note: 'Внутрішня нотатка до звернення',
} as const;

export interface SupportChange {
  actor: PlatformUserView;
  ip: string | null;
}

const notFound = () => new AppError(404, 'not_found', 'Звернення не знайдено');

const contains = (value: string) => ({
  contains: value.replace(/[\\%_]/g, '\\$&'),
  mode: 'insensitive' as const,
});

const TICKET_SELECT = {
  id: true,
  subject: true,
  category: true,
  status: true,
  createdAt: true,
  lastMessageAt: true,
  lastMessageBy: true,
  createdByName: true,
  messageCount: true,
  organizationId: true,
  organization: { select: { id: true, name: true } },
} as const;
type TicketRow = Prisma.SupportTicketGetPayload<{ select: typeof TICKET_SELECT }>;

const view = (t: TicketRow): PlatformTicketView => ({
  id: t.id,
  subject: t.subject,
  category: t.category as PlatformTicketView['category'],
  status: t.status as SupportStatus,
  createdAt: t.createdAt.toISOString(),
  lastMessageAt: t.lastMessageAt.toISOString(),
  lastMessageBy: t.lastMessageBy as 'client' | 'team',
  createdByName: t.createdByName,
  client: t.organization,
  messageCount: t.messageCount,
});

export async function listTickets(
  db: PrismaClient,
  q: SupportListQuery,
): Promise<PlatformTicketList> {
  const and: Prisma.SupportTicketWhereInput[] = [{ organization: { deletedAt: null } }];
  if (q.status) and.push({ status: q.status });
  if (q.client) and.push({ organizationId: q.client });
  if (q.search) {
    const like = contains(q.search);
    and.push({
      OR: [
        { subject: like },
        { createdByName: like },
        { organization: { name: like } },
        { organization: { displayName: like } },
      ],
    });
  }
  const where: Prisma.SupportTicketWhereInput = { AND: and };
  const [total, rows, newCount] = await Promise.all([
    db.supportTicket.count({ where }),
    db.supportTicket.findMany({
      where,
      select: TICKET_SELECT,
      orderBy: [{ lastMessageAt: 'desc' }, { id: 'desc' }],
      skip: (q.page - 1) * q.pageSize,
      take: q.pageSize,
    }),
    db.supportTicket.count({ where: { status: 'new', organization: { deletedAt: null } } }),
  ]);
  return { total, page: q.page, pageSize: q.pageSize, newCount, items: rows.map(view) };
}

export const clientsWithTickets = (db: PrismaClient) =>
  db.organization.findMany({
    where: { deletedAt: null, supportTickets: { some: {} } },
    select: { id: true, name: true },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
    take: 500,
  });

export async function ticketDetail(db: PrismaClient, id: string): Promise<PlatformTicketDetail> {
  const ticket = await db.supportTicket.findFirst({
    where: { id, organization: { deletedAt: null } },
    select: TICKET_SELECT,
  });
  if (!ticket) throw notFound();
  const [messages, notes] = await Promise.all([
    db.supportMessage.findMany({
      where: { ticketId: id },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      include: {
        attachments: { select: ATTACHMENT_INFO, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
      },
    }),
    db.supportNote.findMany({
      where: { ticketId: id },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }),
  ]);
  return {
    ticket: view(ticket),
    messages: messages.map((m) => ({
      id: m.id,
      author: m.author as 'client' | 'team',
      authorName: m.authorName,
      body: m.body,
      createdAt: m.createdAt.toISOString(),
      attachments: m.attachments.map(attachmentView),
    })),
    notes: notes.map((n) => ({
      id: n.id,
      authorName: n.authorName,
      body: n.body,
      createdAt: n.createdAt.toISOString(),
    })),
  };
}

export interface Replied {
  organizationId: string;
  subject: string;
  creatorId: string;
  status: SupportStatus;
}

/** The answer of the team: the message, its files, the new status and the journal row, in one transaction. */
export async function replyToTicket(
  db: PrismaClient,
  now: Date,
  change: SupportChange,
  id: string,
  input: { body: string; status: SupportStatus },
  files: readonly PreparedAttachment[],
): Promise<Replied> {
  return db.$transaction(
    async (tx) => {
      const ticket = await tx.supportTicket.findFirst({
        where: { id, organization: { deletedAt: null } },
      });
      if (!ticket) throw notFound();
      assertMessageRoom(ticket.messageCount);
      if (files.length > 0) {
        const used = await tx.supportAttachment.aggregate({
          where: { organizationId: ticket.organizationId },
          _sum: { bytes: true },
        });
        assertQuota(used._sum.bytes ?? 0, files);
      }
      const message = await tx.supportMessage.create({
        data: {
          organizationId: ticket.organizationId,
          ticketId: id,
          author: 'team',
          authorId: change.actor.id,
          authorName: change.actor.name,
          body: input.body,
          createdAt: now,
        },
      });
      for (const f of files) {
        await tx.supportAttachment.create({
          data: {
            organizationId: ticket.organizationId,
            ticketId: id,
            messageId: message.id,
            name: f.name,
            mime: f.mime,
            bytes: f.bytes,
            sha256: f.sha256,
            data: f.data,
            createdAt: now,
          },
        });
      }
      await tx.supportTicket.update({
        where: { id },
        data: {
          status: input.status,
          lastMessageAt: now,
          lastMessageBy: 'team',
          messageCount: { increment: 1 },
        },
      });
      await writePlatformAudit(tx, {
        ...change,
        action: 'support.reply',
        entity: 'support_ticket',
        entityId: id,
        organizationId: ticket.organizationId,
        before: { status: ticket.status },
        after: { status: input.status, files: files.length },
        reason: REASONS.reply,
      });
      return {
        organizationId: ticket.organizationId,
        subject: ticket.subject,
        creatorId: ticket.createdBy,
        status: input.status,
      };
    },
    { isolationLevel: 'Serializable', timeout: 15_000 },
  );
}

export async function changeStatus(
  db: PrismaClient,
  change: SupportChange,
  id: string,
  status: SupportStatus,
): Promise<{ changed: boolean }> {
  return db.$transaction(async (tx) => {
    const ticket = await tx.supportTicket.findFirst({
      where: { id, organization: { deletedAt: null } },
      select: { status: true, organizationId: true },
    });
    if (!ticket) throw notFound();
    if (ticket.status === status) return { changed: false };
    await tx.supportTicket.update({ where: { id }, data: { status } });
    await writePlatformAudit(tx, {
      ...change,
      action: 'support.status',
      entity: 'support_ticket',
      entityId: id,
      organizationId: ticket.organizationId,
      before: { status: ticket.status },
      after: { status },
      reason: REASONS.status,
    });
    return { changed: true };
  });
}

export async function addNote(
  db: PrismaClient,
  now: Date,
  change: SupportChange,
  id: string,
  body: string,
): Promise<{ id: string }> {
  return db.$transaction(async (tx) => {
    const ticket = await tx.supportTicket.findFirst({
      where: { id, organization: { deletedAt: null } },
      select: { organizationId: true },
    });
    if (!ticket) throw notFound();
    const count = await tx.supportNote.count({ where: { ticketId: id } });
    if (count >= SUPPORT_LIMITS.messagesPerTicket) {
      throw new AppError(400, 'support_ticket_full', 'У зверненні забагато нотаток');
    }
    const note = await tx.supportNote.create({
      data: {
        organizationId: ticket.organizationId,
        ticketId: id,
        authorId: change.actor.id,
        authorName: change.actor.name,
        body,
        createdAt: now,
      },
    });
    await writePlatformAudit(tx, {
      ...change,
      action: 'support.note',
      entity: 'support_ticket',
      entityId: id,
      organizationId: ticket.organizationId,
      after: { note: note.id },
      reason: REASONS.note,
    });
    return { id: note.id };
  });
}
