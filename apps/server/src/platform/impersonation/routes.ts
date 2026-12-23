// "Sign in as the client" on the platform side (ADR 0019, А1): the one-time ticket and the
// permission to use it. The cabinet side (exchange, end, the restrictions) is in auth/.
import { randomBytes } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { revokeSupportAccess } from '../../auth/impersonation.js';
import { SUPPORT_TICKET_TTL_MS } from '../../auth/impersonation-policy.js';
import { hashToken } from '../../auth/token.js';
import type { PrismaClient } from '../../db.js';
import { AppError, validate } from '../../http-errors.js';
import { writePlatformAudit, reasonSchema } from '../audit.js';
import { clientParams } from '../clients/schemas.js';
import { platformGuard, requireStepUp } from '../guard.js';
import type { PlatformModule } from '../modules.js';
import { mayImpersonate } from '../roles.js';
import { teamTransaction } from '../team/service.js';

const BODY_LIMIT = 4 * 1024;

const issueBody = z.object({ reason: reasonSchema }).strict();
const userParams = z.object({
  id: z
    .string()
    .max(64)
    .regex(/^[A-Za-z0-9_-]+$/),
});
const permissionBody = z.object({ canImpersonate: z.boolean(), reason: reasonSchema }).strict();

/** Runs after platformGuard(): the permission is read fresh, so taking it away acts at once. */
const requirePermission =
  (db: PrismaClient) =>
  async (req: FastifyRequest): Promise<void> => {
    const user = req.platform
      ? await db.platformUser.findUnique({
          where: { id: req.platform.user.id },
          select: { role: true, canImpersonate: true, disabledAt: true },
        })
      : null;
    if (!user || user.disabledAt || !mayImpersonate(user)) {
      throw new AppError(
        403,
        'impersonation_not_allowed',
        'Вхід у кабінет клієнта вам не дозволено: зверніться до власника платформи',
      );
    }
  };

export const impersonationModule: PlatformModule = (scope, { config, db, clock, clientIp }) => {
  scope.post(
    '/clients/:id/impersonate',
    {
      onRequest: [platformGuard('owner', 'manager'), requirePermission(db), requireStepUp],
      bodyLimit: BODY_LIMIT,
    },
    async (req) => {
      const { id } = validate(req).params(clientParams);
      const { reason } = validate(req).body(issueBody);
      const actor = req.platform!.user;
      const token = randomBytes(32).toString('base64url');
      await db.$transaction(async (tx) => {
        const org = await tx.organization.findUnique({
          where: { id },
          select: { id: true, deletedAt: true },
        });
        if (!org) throw new AppError(404, 'not_found', 'Клієнта не знайдено');
        if (org.deletedAt) {
          throw new AppError(409, 'client_closed', 'Клієнта закрито: вхід неможливий');
        }
        const owner = await tx.user.findFirst({
          where: { organizationId: id, role: 'owner' },
          select: { id: true },
        });
        if (!owner) {
          throw new AppError(409, 'no_owner', 'У закладу немає власника: призначте його в картці');
        }
        const createdAt = new Date(clock());
        const ticket = await tx.impersonationTicket.create({
          data: {
            tokenHash: hashToken(token),
            platformUserId: actor.id,
            organizationId: id,
            createdAt,
            expiresAt: new Date(createdAt.getTime() + SUPPORT_TICKET_TTL_MS),
          },
          select: { id: true, expiresAt: true },
        });
        await writePlatformAudit(tx, {
          actor,
          ip: clientIp(req),
          action: 'platform.impersonation.ticket_issued',
          entity: 'impersonation_ticket',
          entityId: ticket.id,
          organizationId: id,
          after: { ticketId: ticket.id, expiresAt: ticket.expiresAt },
          reason,
        });
      });
      // The origin comes from the configuration only (never from Host or the client); without it the
      // link is relative (development: one origin through the proxy). The ticket is in the fragment: a
      // browser never sends it to a server, so it stays out of access logs and Referer.
      return {
        url: `${config.cabinetOrigin ?? ''}${config.cabinetBasePath}/impersonate#ticket=${token}`,
      };
    },
  );

  scope.patch(
    '/users/:id/impersonation',
    { onRequest: [platformGuard('owner'), requireStepUp], bodyLimit: BODY_LIMIT },
    async (req) => {
      const { id } = validate(req).params(userParams);
      const { canImpersonate, reason } = validate(req).body(permissionBody);
      await teamTransaction(db, req.platform!.user, async (tx) => {
        const user = await tx.platformUser.findUnique({
          where: { id },
          select: { id: true, email: true, role: true, canImpersonate: true },
        });
        if (!user) throw new AppError(404, 'not_found', 'Співробітника не знайдено');
        // A partner never enters a client's cabinet, whatever the flag says (ADR 0050).
        if (user.role === 'partner') {
          throw new AppError(404, 'not_found', 'Співробітника не знайдено');
        }
        if (user.role === 'owner' && !canImpersonate) {
          throw new AppError(
            409,
            'owner_always_may',
            'Власник платформи завжди може входити в кабінет клієнта',
          );
        }
        await tx.platformUser.update({ where: { id }, data: { canImpersonate } });
        const ip = clientIp(req);
        if (!canImpersonate) await revokeSupportAccess(tx, user, ip);
        await writePlatformAudit(tx, {
          actor: req.platform!.user,
          ip,
          action: 'platform_user.impersonation',
          entity: 'platform_user',
          entityId: id,
          before: { canImpersonate: user.canImpersonate },
          after: { canImpersonate },
          reason,
        });
      });
      return { ok: true };
    },
  );
};
