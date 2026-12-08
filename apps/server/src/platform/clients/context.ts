// What the client and access services share: who changes, and the lookup of a client.
import type { Prisma } from '../../generated/prisma/client.js';
import { AppError } from '../../http-errors.js';
import type { PlatformActor } from '../roles.js';

export interface Change {
  actor: PlatformActor;
  ip: string;
  reason: string;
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
