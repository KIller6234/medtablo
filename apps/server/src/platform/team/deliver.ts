// Delivery of a one-time setup link (ADR 0023): mailed to the person; when no letter went out the
// link is answered once to the owner who asked. Shared by the team (СА-11) and the partner users (ADR 0050).
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { PrismaClient } from '../../db.js';
import { isConsoleTransport, platformSetupMail } from '../../mail/index.js';
import { setupLink } from '../setup/link.js';
import type { SetupTicket } from './service.js';

/** The answers carry a one-time link or a staff list: never cached. */
export const noStore = async (_req: unknown, reply: FastifyReply, payload: unknown) => {
  void reply.header('Cache-Control', 'no-store');
  return payload;
};

/**
 * After the commit. The link is answered to the owner only when the letter did not go out: what
 * the person has received nobody else needs.
 */
export function createDeliver(scope: FastifyInstance, db: PrismaClient, clock: () => number) {
  const now = () => new Date(clock());
  return async function deliver<U extends { id: string; email: string; name: string }>(
    req: FastifyRequest,
    page: URL,
    user: U,
    ticket: SetupTicket,
  ) {
    const link = setupLink(page, ticket.token);
    const issued = { user, expiresAt: ticket.expiresAt.toISOString() };
    // Without SMTP the console transport would write the link into the log.
    if (isConsoleTransport(scope.mailTransport)) {
      return { ...issued, link, delivery: 'not_configured' as const };
    }
    try {
      await scope.mailTransport.send({
        to: user.email,
        ...platformSetupMail({ link, name: user.name }),
        retry: {
          key: `platform_setup:${user.id}`,
          stillWanted: async () =>
            (await db.platformSetupToken.count({
              where: { id: ticket.tokenId, usedAt: null, expiresAt: { gt: now() } },
            })) > 0,
        },
      });
      return { ...issued, delivery: 'sent' as const };
    } catch (err) {
      req.log.error(
        { err: { message: (err as Error).message }, kind: 'platform_setup' },
        'mail not sent',
      );
      return { ...issued, link, delivery: 'failed' as const };
    }
  };
}
