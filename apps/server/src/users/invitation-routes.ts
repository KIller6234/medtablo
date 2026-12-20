// The cabinet side of invitations: administrators and the owner invite, list and revoke. The public
// accept route is auth/recovery-routes.ts. All of it is closed to a support session
// (impersonation-policy.ts): a third party must not add accounts to a clinic.
import { invitationCreateSchema, type InvitationIssued } from '@medtablo/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { guard, tenantDb } from '../auth/index.js';
import type { Config } from '../config.js';
import type { PrismaClient } from '../db.js';
import { AppError, validate } from '../http-errors.js';
import {
  cabinetLink,
  ConsoleTransport,
  customizeMail,
  invitationMail,
  maskEmail,
  type MailRetry,
  type MailTransport,
} from '../mail/index.js';
import { createLimiter, type ImportRateLimit } from '../user-limiter.js';
import { INVITATION_TTL_DAYS } from '@medtablo/shared';
import {
  issueInvitationIn,
  listInvitations,
  mayGrant,
  revokeInvitation,
  toView,
} from './invitations.js';
import { assertBranchGrant } from './service.js';
import { isUniqueViolation, withConflictRetry } from '../tx-errors.js';

const idParams = z.object({ id: z.string().min(1).max(64) });
const BODY_LIMIT = 4 * 1024;
const DEFAULT_RATE: ImportRateLimit = { max: 20, windowMs: 60_000 };

export interface InvitationDeps {
  config: Config;
  db: PrismaClient;
  transport: MailTransport;
  clock: () => number;
  rate?: ImportRateLimit;
}

/** The link may be shown to the person who asked for it only on a development machine. */
export const devLinkAllowed = (config: Config, transport: MailTransport): boolean =>
  !config.isProduction && transport instanceof ConsoleTransport;

/** The repeat of an invitation mail: dropped once it is used, revoked or expired. */
export const invitationRetry = (
  db: PrismaClient,
  id: string,
  organizationId: string,
  clock: () => number,
): MailRetry => ({
  key: `invitation:${id}`,
  stillWanted: async () =>
    (await db.invitation.count({
      where: {
        id,
        organizationId,
        usedAt: null,
        revokedAt: null,
        expiresAt: { gt: new Date(clock()) },
      },
    })) > 0,
});

/**
 * Sends the invitation mail after the commit. A transport failure never loses the invitation: the
 * caller is told, and the link keeps working. Nothing but the kind of mail is logged.
 */
export async function deliverInvitation(
  deps: Pick<InvitationDeps, 'config' | 'transport' | 'db'>,
  log: FastifyRequest['log'],
  p: {
    organizationId: string;
    email: string;
    token: string;
    clinic: string;
    role: Parameters<typeof invitationMail>[0]['role'];
    /** Name or login of the person who invites, or the platform. Never an address. */
    inviter: string;
    /** The inviter for an English mail, when the inviter is the platform. */
    inviterEn?: string;
    /** A temporary failure is repeated while this invitation is still open. */
    retry: MailRetry;
  },
): Promise<{ delivery: InvitationIssued['delivery']; link: string }> {
  const link = cabinetLink(deps.config, 'invite', p.token);
  try {
    const mail = await customizeMail(deps.db, deps.config, {
      organizationId: p.organizationId,
      kind: 'invitation',
      base: invitationMail({
        link,
        clinic: p.clinic,
        role: p.role,
        days: INVITATION_TTL_DAYS,
        inviter: p.inviter,
      }),
      vars: {
        orgName: p.clinic,
        inviterName: p.inviter,
        ...(p.inviterEn ? { inviterNameEn: p.inviterEn } : {}),
        role: p.role,
        link,
        ttlMs: INVITATION_TTL_DAYS * 86_400_000,
      },
      log,
    });
    await deps.transport.send({ to: p.email, retry: p.retry, ...mail });
    return { delivery: 'sent', link };
  } catch (err) {
    log.error(
      { err: { message: (err as Error).message }, kind: 'invitation' },
      'invitation mail failed',
    );
    return { delivery: 'failed', link };
  }
}

export async function registerInvitationRoutes(
  app: FastifyInstance,
  deps: InvitationDeps,
): Promise<void> {
  const { config, db, transport, clock } = deps;
  const limit = createLimiter(deps.rate ?? DEFAULT_RATE);
  const admin = { onRequest: guard('admin'), bodyLimit: BODY_LIMIT };

  app.get('/api/invitations', { onRequest: guard('admin') }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    return { items: await listInvitations(tenantDb(req, db), new Date(clock())) };
  });

  app.post('/api/invitations', admin, async (req, reply) => {
    limit(req);
    const input = validate(req).body(invitationCreateSchema);
    const { user } = req.auth!;
    if (!mayGrant(user.role, input.role)) {
      throw new AppError(403, 'forbidden', 'Не можна запросити роль вищу за власну');
    }
    const scoped = tenantDb(req, db);
    const now = new Date(clock());
    const branchIds = input.branchIds ?? [];
    await assertBranchGrant(scoped, input.role, branchIds);
    app.invitationRecipients.check(user.organizationId, input.email);
    let issued;
    try {
      issued = await withConflictRetry(() =>
        scoped.$transaction(
          (tx) =>
            issueInvitationIn(tx, {
              organizationId: user.organizationId,
              email: input.email,
              role: input.role,
              branchIds,
              inviter: { userId: user.id },
              now,
            }),
          { isolationLevel: 'Serializable' },
        ),
      );
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new AppError(409, 'invitation_exists', 'Цю адресу вже запрошено, запрошення ще діє');
      }
      throw err;
    }
    app.invitationRecipients.record(user.organizationId, input.email);
    const org = await scoped.organization.findFirst({ select: { name: true, displayName: true } });
    const sent = await deliverInvitation(deps, req.log, {
      organizationId: user.organizationId,
      email: input.email,
      token: issued.token,
      clinic: org?.displayName ?? org?.name ?? '',
      role: input.role,
      inviter: user.name || user.login,
      retry: invitationRetry(db, issued.row.id, user.organizationId, clock),
    });
    req.audit = {
      entity: 'invitation',
      entityId: issued.row.id,
      action: 'invitation.create',
      details: {
        role: input.role,
        email: maskEmail(input.email),
        delivery: sent.delivery,
        ...(branchIds.length ? { branchIds } : {}),
      },
    };
    const body: InvitationIssued = {
      invitation: toView(issued.row, now),
      delivery: sent.delivery,
      ...(devLinkAllowed(config, transport) ? { devLink: sent.link } : {}),
    };
    return reply.status(201).send(body);
  });

  app.delete('/api/invitations/:id', { onRequest: guard('admin') }, async (req, reply) => {
    const { id } = validate(req).params(idParams);
    const view = await revokeInvitation(
      tenantDb(req, db),
      id,
      req.auth!.user.role,
      new Date(clock()),
    );
    req.audit = {
      entity: 'invitation',
      entityId: id,
      action: 'invitation.revoke',
      details: { role: view.role, email: maskEmail(view.email) },
    };
    return reply.status(204).send();
  });
}
