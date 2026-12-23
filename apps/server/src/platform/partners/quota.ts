// The quota of a partner (ADR 0050): how much it may make ITSELF. The check and the insert run in one
// transaction under a row lock of the Partner, so parallel requests of one partner queue up here and
// cannot both take the last place. The platform's own changes (an assignment, an extension) are not
// limited by it.
import type { PrismaClient } from '../../db.js';
import type { Partner, Prisma } from '../../generated/prisma/client.js';
import { AppError } from '../../http-errors.js';

type Db = PrismaClient | Prisma.TransactionClient;

export interface Usage {
  clients: number;
  /** Not closed accesses of the live clients. */
  accesses: number;
}

export async function usageOf(db: Db, partnerId: string): Promise<Usage> {
  const [clients, accesses] = await Promise.all([
    db.organization.count({ where: { partnerId, deletedAt: null } }),
    db.entitlement.count({
      where: { organization: { partnerId, deletedAt: null }, status: { not: 'closed' } },
    }),
  ]);
  return { clients, accesses };
}

/**
 * Locks the partner row until the end of the transaction and returns it. A missing or suspended
 * partner stops the work here (403): a session that outlived the suspension changes nothing.
 */
export async function lockActivePartner(
  tx: Prisma.TransactionClient,
  id: string,
): Promise<Partner> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "Partner" WHERE id = ${id} FOR UPDATE`;
  const partner = rows.length > 0 ? await tx.partner.findUnique({ where: { id } }) : null;
  if (!partner || partner.status !== 'active') {
    throw new AppError(403, 'partner_suspended', 'Обліковий запис партнера призупинено');
  }
  return partner;
}

const exceeded = (code: string, what: string, used: number, max: number) =>
  new AppError(
    409,
    code,
    max === 0
      ? `Квоту на ${what} не задано: зверніться до адміністрації платформи`
      : `Квоту вичерпано: ${used} з ${max} ${what}. Зверніться до адміністрації платформи`,
    { used, max },
  );

/** Room for one more client. Call after lockActivePartner() in the same transaction. */
export async function assertRoomForClient(tx: Prisma.TransactionClient, partner: Partner) {
  const { clients } = await usageOf(tx, partner.id);
  if (clients >= partner.maxClients) {
    throw exceeded('quota_clients_exceeded', 'клієнтів', clients, partner.maxClients);
  }
}

/** Room for one more open access. */
export async function assertRoomForAccess(tx: Prisma.TransactionClient, partner: Partner) {
  const { accesses } = await usageOf(tx, partner.id);
  if (accesses >= partner.maxAccesses) {
    throw exceeded('quota_accesses_exceeded', 'доступів', accesses, partner.maxAccesses);
  }
}
