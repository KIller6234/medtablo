// The first owner of a clinic (P1.17, ADR 0022): the platform invites a person by e-mail, and the
// person sets the own login and password. The platform never knows the password, and there is no
// "temporary password" action (the owner's decision). The same rules as the cabinet's invitations,
// run in the platform's own transaction so the journal row and the invitation commit together.
import type { InvitationIssued } from '@medtablo/shared';
import type { FastifyRequest } from 'fastify';
import type { Config } from '../../config.js';
import type { PrismaClient } from '../../db.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { maskEmail, type MailTransport } from '../../mail/index.js';
import { isUniqueViolation, withConflictRetry } from '../../tx-errors.js';
import { AppError } from '../../http-errors.js';
import {
  deliverInvitation,
  devLinkAllowed,
  invitationRetry,
} from '../../users/invitation-routes.js';
import type { RecipientLimiter } from '../../users/invitation-limits.js';
import { issueInvitationIn, toView } from '../../users/invitations.js';
import { writePlatformAudit } from '../audit.js';
import { findClient, lockLiveClient, notFound, type Change } from './context.js';

export async function inviteOwner(
  deps: {
    db: PrismaClient;
    config: Config;
    transport: MailTransport;
    recipients: RecipientLimiter;
    log: FastifyRequest['log'];
  },
  now: Date,
  change: Change,
  organizationId: string,
  email: string,
  by?: {
    /** Who the mail says invites; the platform when absent. */
    inviter: string;
    inviterEn: string;
    /** Runs in the invitation's transaction, after the client is locked: a refusal throws. */
    inTx?: (tx: Prisma.TransactionClient) => Promise<void>;
  },
): Promise<InvitationIssued> {
  const { db, config, transport, log, recipients } = deps;
  recipients.checkPlatform(organizationId);
  let made;
  try {
    made = await withConflictRetry(() =>
      db.$transaction(
        async (tx) => {
          if (!(await lockLiveClient(tx, organizationId))) throw notFound();
          await by?.inTx?.(tx);
          const client = await findClient(tx, organizationId);
          const issued = await issueInvitationIn(tx, {
            organizationId,
            email,
            role: 'owner',
            inviter: { platformUserId: change.actor.id },
            now,
          });
          await writePlatformAudit(tx, {
            ...change,
            action: 'invitation.create',
            entity: 'invitation',
            entityId: issued.row.id,
            organizationId,
            // The address is masked and the token is not here: the journal is read by many.
            after: { role: 'owner', email: maskEmail(email), expiresAt: issued.row.expiresAt },
          });
          return { ...issued, clinic: client.displayName ?? client.name };
        },
        { isolationLevel: 'Serializable' },
      ),
    );
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new AppError(
        409,
        'owner_invitation_exists',
        'Запрошення власника вже надіслано й ще діє',
      );
    }
    throw err;
  }
  recipients.recordPlatform(organizationId);
  const sent = await deliverInvitation({ db, config, transport }, log, {
    organizationId,
    email,
    token: made.token,
    clinic: made.clinic,
    role: 'owner',
    inviter: by?.inviter ?? 'Адміністрація платформи МедТабло',
    inviterEn: by?.inviterEn ?? 'MedTablo platform administration',
    retry: invitationRetry(db, made.row.id, organizationId, () => Date.now()),
  });
  return {
    invitation: toView(made.row, now),
    delivery: sent.delivery,
    ...(devLinkAllowed(config, transport) ? { devLink: sent.link } : {}),
  };
}

/**
 * Withdraws the open owner invitation (a lost mail, a wrong address) so that a new one can be sent
 * at once. The journal row is written in the same transaction.
 */
export async function revokeOwnerInvitation(
  db: PrismaClient,
  now: Date,
  change: Change,
  organizationId: string,
): Promise<void> {
  await db.$transaction(
    async (tx) => {
      await findClient(tx, organizationId);
      const open = await tx.invitation.findFirst({
        where: {
          organizationId,
          role: 'owner',
          usedAt: null,
          revokedAt: null,
          expiresAt: { gt: now },
        },
        select: { id: true, email: true },
      });
      if (!open) throw new AppError(404, 'not_found', 'Відкритого запрошення власника немає');
      const { count } = await tx.invitation.updateMany({
        where: { id: open.id, usedAt: null, revokedAt: null },
        data: { revokedAt: now },
      });
      if (count === 0) throw new AppError(404, 'not_found', 'Відкритого запрошення власника немає');
      await writePlatformAudit(tx, {
        ...change,
        action: 'invitation.revoke',
        entity: 'invitation',
        entityId: open.id,
        organizationId,
        after: { role: 'owner', email: maskEmail(open.email) },
      });
    },
    { isolationLevel: 'Serializable' },
  );
}
