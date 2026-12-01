// Shared by every module that attaches something to a floor (doctors, screens).
import type { tenantDb } from '../auth/index.js';
import { AppError } from '../http-errors.js';
import { isForeignKeyViolation } from '../tx-errors.js';

export const floorNotFound = () => new AppError(400, 'floor_not_found', 'Поверх не знайдено');

/** The floor must belong to the caller's organization (the tenant extension does not check FKs). */
export async function assertFloor(
  scoped: Pick<ReturnType<typeof tenantDb>, 'floor'>,
  floorId: string,
): Promise<void> {
  const floor = await scoped.floor.findFirst({ where: { id: floorId }, select: { id: true } });
  if (!floor) throw floorNotFound();
}

/** `.catch` handler: a floor deleted between the check and the write is a foreign-key violation -> 400, not 500. */
export const floorGone = (e: unknown): never => {
  if (isForeignKeyViolation(e)) throw floorNotFound();
  throw e;
};
