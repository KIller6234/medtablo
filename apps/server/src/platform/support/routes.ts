// /api/platform/support (СА-8): the requests of every clinic. The owner and the manager read and answer
// (ADR 0017); every change is journalled in the same transaction with a fixed reason (service.ts).
//   GET   /support/tickets, /support/clients      the queue and the clinics for its filter
//   GET   /support/tickets/:id                    the request, its messages and the internal notes
//   POST  /support/tickets/:id/reply              an answer (+ files, + the new status); the clinic is mailed
//   PATCH /support/tickets/:id                    the status
//   POST  /support/tickets/:id/notes              an internal note (never shown to the clinic)
//   GET   /support/attachments/:id                a file of any message, as a download only
import {
  supportNoteInputSchema,
  supportStatusChangeSchema,
  supportTeamReplySchema,
  type SupportAttachmentInput,
  type SupportStatus,
} from '@medtablo/shared';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  oneLine,
  supportReplyMail,
  ConsoleTransport,
  type MailTransport,
} from '../../mail/index.js';
import { AppError, validate } from '../../http-errors.js';
import { LOCKED_RESPONSE_CSP } from '../../security-headers.js';
import { MINUTE_MS } from '../../screens/limits.js';
import { WindowLimiter } from '../../screens/window-limiter.js';
import { attachmentDisposition, prepareAttachments } from '../../support/attachments.js';
import { SUPPORT_BODY_LIMIT } from '../../support/common.js';
import { gated, sharedUploadGate } from '../../support/gate.js';
import type { PrismaClient } from '../../db.js';
import { platformGuard } from '../guard.js';
import type { PlatformModule } from '../modules.js';
import { idParams, listQuery } from './schemas.js';
import {
  addNote,
  changeStatus,
  clientsWithTickets,
  listTickets,
  replyToTicket,
  ticketDetail,
  type Replied,
  type SupportChange,
} from './service.js';

const SMALL_BODY = 8 * 1024;
const MAIL_WAIT_MS = 8_000;

/** Who is told about an answer: the person who wrote the request, else the owners, else the administrators. */
async function recipients(db: PrismaClient, r: Replied): Promise<string[]> {
  const verified = { email: { not: null }, emailVerifiedAt: { not: null } } as const;
  const base = { organizationId: r.organizationId, ...verified };
  const pick = async (where: object): Promise<string[]> =>
    (await db.user.findMany({ where: { ...base, ...where }, select: { email: true } }))
      .map((u) => u.email)
      .filter((e): e is string => e !== null);
  for (const where of [{ id: r.creatorId }, { role: 'owner' }, { role: 'admin' }]) {
    const found = await pick(where);
    if (found.length > 0) return [...new Set(found)].slice(0, 5);
  }
  return [];
}

export const supportModule: PlatformModule = (scope, { config, db, clock, clientIp }) => {
  const guard = platformGuard('owner', 'manager');
  const read = { onRequest: guard };
  const writes = new WindowLimiter(30, MINUTE_MS, clock);
  const throttle = async (req: FastifyRequest) => {
    const verdict = writes.hit(req.platform!.user.id);
    if (!verdict.ok) {
      throw new AppError(429, 'rate_limited', 'Забагато запитів, спробуйте пізніше', {
        retryAfterSec: verdict.retryAfterSec,
      });
    }
  };
  const change = (req: FastifyRequest): SupportChange => ({
    actor: req.platform!.user,
    ip: clientIp(req),
  });
  const cabinetUrl = config.publicUrl ? `${config.publicUrl}${config.cabinetBasePath}/` : undefined;
  const transport = (): MailTransport => scope.mailTransport;

  scope.get('/support/tickets', read, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    return listTickets(db, validate(req).query(listQuery));
  });

  scope.get('/support/clients', read, async (_req, reply) => {
    reply.header('cache-control', 'no-store');
    return { items: await clientsWithTickets(db) };
  });

  scope.get('/support/tickets/:id', read, async (req, reply) => {
    const { id } = validate(req).params(idParams);
    reply.header('cache-control', 'no-store');
    return ticketDetail(db, id);
  });

  /** After the commit; never turns a stored answer into an error. */
  async function tell(req: FastifyRequest, r: Replied): Promise<'sent' | 'none' | 'failed'> {
    const mail = transport();
    // Without SMTP the console transport only prints to the log: nothing was delivered.
    if (mail instanceof ConsoleTransport && config.isProduction) return 'none';
    try {
      const to = await recipients(db, r);
      if (to.length === 0) return 'none';
      const org = await db.organization.findUnique({
        where: { id: r.organizationId },
        select: { name: true, displayName: true },
      });
      const settings = await db.settings.findFirst({
        where: { organizationId: r.organizationId },
        select: { langRotation: true },
      });
      const langs = (settings?.langRotation as { langs?: unknown } | null)?.langs;
      const text = supportReplyMail({
        clinic: org?.displayName ?? org?.name ?? '',
        subject: oneLine(r.subject, 150),
        status: r.status as Exclude<SupportStatus, 'new'>,
        en: Array.isArray(langs) && langs[0] === 'en',
        cabinetUrl,
      });
      // All addresses at once, under one common deadline: a hanging SMTP server costs the operator
      // MAIL_WAIT_MS at most, not MAIL_WAIT_MS per address.
      const deadline = new Promise<'timeout'>((resolve) =>
        setTimeout(() => resolve('timeout'), MAIL_WAIT_MS).unref(),
      );
      const sending = Promise.allSettled(to.map((address) => mail.send({ to: address, ...text })));
      const outcome = await Promise.race([sending, deadline]);
      if (outcome === 'timeout') {
        req.log.warn({ kind: 'support_reply' }, 'mail not confirmed in time');
        return 'failed';
      }
      for (const o of outcome) {
        if (o.status === 'rejected') {
          req.log.warn(
            { err: (o.reason as Error).message, kind: 'support_reply' },
            'mail not sent',
          );
        }
      }
      const delivered = outcome.some((o) => o.status === 'fulfilled');
      return delivered ? 'sent' : 'failed';
    } catch (err) {
      req.log.error({ err: (err as Error).message }, 'support reply mail failed');
      return 'failed';
    }
  }

  scope.post(
    '/support/tickets/:id/reply',
    { onRequest: [guard, throttle], bodyLimit: SUPPORT_BODY_LIMIT },
    async (req, reply) => {
      const { id } = validate(req).params(idParams);
      const body = validate(req).body(supportTeamReplySchema);
      const inputs = body.attachments as SupportAttachmentInput[];
      const done = await gated(sharedUploadGate, inputs.length > 0, () =>
        replyToTicket(
          db,
          new Date(clock()),
          change(req),
          id,
          { body: body.body, status: body.status },
          prepareAttachments(inputs),
        ),
      );
      const mail = await tell(req, done);
      reply.header('cache-control', 'no-store');
      return { status: done.status, mail };
    },
  );

  scope.patch(
    '/support/tickets/:id',
    { onRequest: [guard, throttle], bodyLimit: SMALL_BODY },
    async (req, reply) => {
      const { id } = validate(req).params(idParams);
      const { status } = validate(req).body(supportStatusChangeSchema);
      const out = await changeStatus(db, change(req), id, status);
      reply.header('cache-control', 'no-store');
      return { status, changed: out.changed };
    },
  );

  scope.post(
    '/support/tickets/:id/notes',
    { onRequest: [guard, throttle], bodyLimit: SMALL_BODY },
    async (req, reply) => {
      const { id } = validate(req).params(idParams);
      const { body } = validate(req).body(supportNoteInputSchema);
      const note = await addNote(db, new Date(clock()), change(req), id, body);
      reply.header('cache-control', 'no-store');
      return reply.status(201).send(note);
    },
  );

  scope.get('/support/attachments/:id', read, async (req, reply) => {
    const { id } = validate(req).params(z.strictObject({ id: idParams.shape.id }));
    const row = await db.supportAttachment.findFirst({
      where: { id, organization: { deletedAt: null } },
      select: { name: true, mime: true, data: true },
    });
    if (!row) throw new AppError(404, 'not_found', 'Файл не знайдено');
    reply
      .header('content-disposition', attachmentDisposition(row.name))
      .header('x-content-type-options', 'nosniff')
      .header('content-security-policy', LOCKED_RESPONSE_CSP)
      .header('cache-control', 'private, no-store')
      .type(row.mime);
    return reply.send(Buffer.from(row.data));
  });
};
