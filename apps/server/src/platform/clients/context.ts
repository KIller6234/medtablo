// What the client and access services share: who changes, and the lookup of a client.
import type { Prisma } from '../../generated/prisma/client.js';
import { AppError } from '../../http-errors.js';
import type { PlatformActor } from '../roles.js';

export interface Change {
  actor: PlatformActor;
  ip: string;
  reason: string;
  /** `partner` when a partner login acts (ADR 0050); the journal row says so. */
  actorType?: 'platform' | 'partner';
}

export const notFound = (what = 'Клієнта не знайдено') => new AppError(404, 'not_found', what);

export const conflict = (code: string, message: string) => new AppError(409, code, message);

export const changedMeanwhile = () =>
  conflict('write_conflict', 'Дані змінилися одночасно, оновіть сторінку');

/** A client that was not deleted. */
export async function findClient(db: Prisma.TransactionClient, id: string) {
  const row = await db.organization.findFirst({ where: { id, deletedAt: null } });
  if (!row) throw notFound();
  return row;
}

/** The name typed to confirm a final action: the same text as on the card. */
export const sameName = (a: string, b: string) =>
  a.normalize('NFC').trim() === b.normalize('NFC').trim();

/**
 * For a transaction that adds something to a client: locks its row against a deletion that runs at
 * the same moment (which takes FOR UPDATE) and says whether the client is still there.
 */
export async function lockLiveClient(
  tx: Pick<Prisma.TransactionClient, '$queryRaw'>,
  id: string,
): Promise<boolean> {
  const rows = await tx.$queryRaw<unknown[]>`
    SELECT id FROM "Organization" WHERE id = ${id} AND "deletedAt" IS NULL FOR SHARE`;
  return rows.length > 0;
}
