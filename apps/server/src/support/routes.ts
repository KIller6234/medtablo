// The cabinet side of the support (КК-7, ADR 0047). The administrator and the owner of a clinic open
// requests and write in them; editors and viewers neither see nor write. Only the own clinic is
// ever reachable (the tenant client scopes every query). A support session (the team signed in as
// the client) never writes: see impersonation-policy.ts.
//   GET  /api/support/tickets                  the requests of the clinic
//   POST /api/support/tickets                  a new request with its first message and files
//   GET  /api/support/tickets/:id              the request with its messages
//   POST /api/support/tickets/:id/messages     a message of the clinic
//   GET  /api/support/attachments/:id          a file, as a download only
import {
  supportMessageCreateSchema,
  supportTicketCreateSchema,
  SUPPORT_LIMITS,
  type SupportAttachmentInput,
  type SupportStatus,
  type SupportTicketDetail,
  type SupportTicketList,
  type SupportTicketView,
} from '@medtablo/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { guard, tenantDb } from '../auth/index.js';
import type { PrismaClient } from '../db.js';
import type { Prisma } from '../generated/prisma/client.js';
import { AppError, validate } from '../http-errors.js';
import { LOCKED_RESPONSE_CSP } from '../security-headers.js';
import { MINUTE_MS } from '../screens/limits.js';
import { WindowLimiter } from '../screens/window-limiter.js';
import { withConflictRetry } from '../tx-errors.js';
import { gated, sharedUploadGate, type UploadGate } from './gate.js';
import {
  attachmentDisposition,
  prepareAttachments,
  type PreparedAttachment,
} from './attachments.js';
import {
  assertMessageRoom,
  assertQuota,
  ATTACHMENT_INFO,
  attachmentView,
  HOUR_MS,
  openLimit,
  rateLimited,
  totalLimit,
  statusAfterClientMessage,
  SUPPORT_BODY_LIMIT,
} from './common.js';

type Scoped = ReturnType<typeof tenantDb>;
/** The transaction client the tenant client hands to its callback. */
type Tx = Parameters<Extract<Parameters<Scoped['$transaction']>[0], (...a: never[]) => unknown>>[0];

const TX = { isolationLevel: 'Serializable', timeout: 15_000 } as const;
const idParams = z.strictObject({
  id: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9_-]+$/),
});

interface TicketRow {
  id: string;
  subject: string;
  category: string;
  status: string;
  createdAt: Date;
  lastMessageAt: Date;
  lastMessageBy: string;
  createdByName: string;
}
export const ticketView = (t: TicketRow): SupportTicketView => ({
  id: t.id,
  subject: t.subject,
  category: t.category as SupportTicketView['category'],
  status: t.status as SupportStatus,
  createdAt: t.createdAt.toISOString(),
  lastMessageAt: t.lastMessageAt.toISOString(),
  lastMessageBy: t.lastMessageBy as 'client' | 'team',
  createdByName: t.createdByName,
});

export interface SupportRouteDeps {
  db: PrismaClient;
  clock: () => number;
  /** Writes per user per minute, on top of the hourly counts (default 20). */
  burstPerMin?: number;
  /** Cap on the uploads decoded at once (default: one shared by the process). */
  uploadGate?: UploadGate;
}

export function registerSupportRoutes(app: FastifyInstance, d: SupportRouteDeps): void {
  const { db } = d;
  const admin = { onRequest: guard('admin') };
  const gate = d.uploadGate ?? sharedUploadGate;
  const burst = new WindowLimiter(d.burstPerMin ?? 20, MINUTE_MS, d.clock);
  const throttle = async (req: FastifyRequest) => {
    const verdict = burst.hit(req.auth!.user.id);
    if (!verdict.ok) {
      throw new AppError(429, 'rate_limited', 'Забагато запитів, спробуйте пізніше', {
        retryAfterSec: verdict.retryAfterSec,
      });
    }
  };
  // The burst limit runs before the body is read, right after the sign-in check.
  const write = { onRequest: [guard('admin'), throttle], bodyLimit: SUPPORT_BODY_LIMIT };
  const notFound = () => new AppError(404, 'not_found', 'Звернення не знайдено');

  /** Hourly counts of the clinic and of the user; rows are counted, so a restart changes nothing. */
  async function assertAllowance(
    tx: Pick<Tx, 'supportTicket' | 'supportMessage'>,
    req: FastifyRequest,
    since: Date,
    kind: 'ticket' | 'message',
  ): Promise<void> {
    const me = req.auth!.user.id;
    const limits = SUPPORT_LIMITS.perHour;
    if (kind === 'ticket') {
      const [org, user] = await Promise.all([
        tx.supportTicket.count({ where: { createdAt: { gte: since } } }),
        tx.supportTicket.count({ where: { createdAt: { gte: since }, createdBy: me } }),
      ]);
      if (org >= limits.ticketsOrg || user >= limits.ticketsUser) throw rateLimited();
    }
    // The first message of a request counts as a message too.
    const [org, user] = await Promise.all([
      tx.supportMessage.count({ where: { author: 'client', createdAt: { gte: since } } }),
      tx.supportMessage.count({
        where: { author: 'client', authorId: me, createdAt: { gte: since } },
      }),
    ]);
    if (org >= limits.messagesOrg || user >= limits.messagesUser) throw rateLimited();
  }

  async function storeFiles(
    tx: Tx,
    ids: { ticketId: string; messageId: string },
    files: readonly PreparedAttachment[],
    at: Date,
  ): Promise<void> {
    if (files.length === 0) return;
    const used = await tx.supportAttachment.aggregate({ _sum: { bytes: true } });
    assertQuota(used._sum.bytes ?? 0, files);
    for (const f of files) {
      // organizationId is added by the tenant client.
      await tx.supportAttachment.create({
        data: {
          ...ids,
          name: f.name,
          mime: f.mime,
          bytes: f.bytes,
          sha256: f.sha256,
          data: f.data,
          createdAt: at,
        } as Prisma.SupportAttachmentUncheckedCreateInput,
      });
    }
  }

  app.get('/api/support/tickets', admin, async (req, reply): Promise<SupportTicketList> => {
    const rows = await tenantDb(req, db).supportTicket.findMany({
      orderBy: [{ lastMessageAt: 'desc' }, { id: 'desc' }],
      take: SUPPORT_LIMITS.listMax,
    });
    reply.header('cache-control', 'no-store');
    return { items: rows.map(ticketView), canWrite: !req.auth!.support };
  });

  app.post('/api/support/tickets', write, async (req, reply) => {
    const body = validate(req).body(supportTicketCreateSchema);
    const inputs = body.attachments as SupportAttachmentInput[];
    const user = req.auth!.user;
    const now = new Date(d.clock());
    const since = new Date(d.clock() - HOUR_MS);
    // The hourly counts are read BEFORE anything is decoded (the transaction repeats them as the final word).
    if (inputs.length > 0) await assertAllowance(tenantDb(req, db), req, since, 'ticket');
    const { id, files } = await gated(gate, inputs.length > 0, async () => {
      const prepared = prepareAttachments(inputs);
      const created = await withConflictRetry(() =>
        tenantDb(req, db).$transaction(async (tx) => {
          await assertAllowance(tx, req, since, 'ticket');
          if ((await tx.supportTicket.count()) >= SUPPORT_LIMITS.totalPerOrg) throw totalLimit();
          const open = await tx.supportTicket.count({ where: { status: { not: 'resolved' } } });
          if (open >= SUPPORT_LIMITS.openPerOrg) throw openLimit();
          const authorName = user.name || user.login;
          const ticket = await tx.supportTicket.create({
            data: {
              subject: body.subject,
              category: body.category,
              createdBy: user.id,
              createdByName: authorName,
              createdAt: now,
              lastMessageAt: now,
            } as Prisma.SupportTicketUncheckedCreateInput,
          });
          const message = await tx.supportMessage.create({
            data: {
              ticketId: ticket.id,
              author: 'client',
              authorId: user.id,
              authorName,
              body: body.body,
              createdAt: now,
            } as Prisma.SupportMessageUncheckedCreateInput,
          });
          await storeFiles(tx, { ticketId: ticket.id, messageId: message.id }, prepared, now);
          return ticket.id;
        }, TX),
      );
      return { id: created, files: prepared };
    });
    req.audit = {
      entity: 'support',
      action: 'support.ticket_create',
      entityId: id,
      details: { category: body.category, files: files.length },
    };
    reply.header('cache-control', 'no-store');
    return reply.status(201).send({ id });
  });

  app.get('/api/support/tickets/:id', admin, async (req, reply): Promise<SupportTicketDetail> => {
    const { id } = validate(req).params(idParams);
    const scoped = tenantDb(req, db);
    const ticket = await scoped.supportTicket.findFirst({ where: { id } });
    if (!ticket) throw notFound();
    const messages = await scoped.supportMessage.findMany({
      where: { ticketId: id },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      include: {
        attachments: { select: ATTACHMENT_INFO, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
      },
    });
    reply.header('cache-control', 'no-store');
    return {
      ticket: ticketView(ticket),
      canWrite: !req.auth!.support,
      messages: messages.map((m) => ({
        id: m.id,
        author: m.author as 'client' | 'team',
        // The team is not named to the clinic: a person of the platform stays inside the platform.
        authorName: m.author === 'client' ? m.authorName : null,
        body: m.body,
        createdAt: m.createdAt.toISOString(),
        attachments: m.attachments.map(attachmentView),
      })),
    };
  });

  app.post('/api/support/tickets/:id/messages', write, async (req, reply) => {
    const { id } = validate(req).params(idParams);
    const body = validate(req).body(supportMessageCreateSchema);
    const inputs = body.attachments as SupportAttachmentInput[];
    const user = req.auth!.user;
    const now = new Date(d.clock());
    const since = new Date(d.clock() - HOUR_MS);
    if (inputs.length > 0) await assertAllowance(tenantDb(req, db), req, since, 'message');
    const { status, files } = await gated(gate, inputs.length > 0, async () => {
      const prepared = prepareAttachments(inputs);
      const next = await withConflictRetry(() =>
        tenantDb(req, db).$transaction(async (tx) => {
          const ticket = await tx.supportTicket.findFirst({ where: { id } });
          if (!ticket) throw notFound();
          assertMessageRoom(ticket.messageCount);
          await assertAllowance(tx, req, since, 'message');
          // A message into a resolved request reopens it: that counts as an open one again.
          if (ticket.status === 'resolved') {
            const open = await tx.supportTicket.count({ where: { status: { not: 'resolved' } } });
            if (open >= SUPPORT_LIMITS.openPerOrg) throw openLimit();
          }
          const message = await tx.supportMessage.create({
            data: {
              ticketId: id,
              author: 'client',
              authorId: user.id,
              authorName: user.name || user.login,
              body: body.body,
              createdAt: now,
            } as Prisma.SupportMessageUncheckedCreateInput,
          });
          await storeFiles(tx, { ticketId: id, messageId: message.id }, prepared, now);
          const after = statusAfterClientMessage(ticket.status as SupportStatus);
          await tx.supportTicket.update({
            where: { id },
            data: {
              status: after,
              lastMessageAt: now,
              lastMessageBy: 'client',
              messageCount: { increment: 1 },
            },
          });
          return after;
        }, TX),
      );
      return { status: next, files: prepared };
    });
    req.audit = {
      entity: 'support',
      action: 'support.message',
      entityId: id,
      details: { files: files.length, status },
    };
    reply.header('cache-control', 'no-store');
    return reply.status(201).send({ status });
  });

  app.get('/api/support/attachments/:id', admin, async (req, reply) => {
    const { id } = validate(req).params(idParams);
    const row = await tenantDb(req, db).supportAttachment.findFirst({
      where: { id },
      select: { name: true, mime: true, data: true },
    });
    if (!row) throw new AppError(404, 'not_found', 'Файл не знайдено');
    // Handed out only as a download, never as a page: even a file that slipped through cannot run.
    reply
      .header('content-disposition', attachmentDisposition(row.name))
      .header('x-content-type-options', 'nosniff')
      .header('content-security-policy', LOCKED_RESPONSE_CSP)
      .header('cache-control', 'private, no-store')
      .type(row.mime);
    return reply.send(Buffer.from(row.data));
  });
}
