// Shared by every module that attaches something to a floor (doctors, screens).
import type { tenantDb } from '../auth/index.js';
import { AppError } from '../http-errors.js';
import { isForeignKeyViolation } from '../tx-errors.js';
import { inBranch, type ActiveBranch } from '../switcher/active-branch.js';

export const floorNotFound = () => new AppError(400, 'floor_not_found', 'Поверх не знайдено');

/**
 * The floor must belong to the caller's organization (the tenant extension does not check FKs).
 * With `active` it must also sit in the active branch of the switcher (R2.3): a floor of another
 * branch is "not found" for a doctor written under this branch. Returns the branch of the floor.
 */
export async function assertFloor(
  scoped: Pick<ReturnType<typeof tenantDb>, 'floor'>,
  floorId: string,
  active?: ActiveBranch,
): Promise<{ id: string; branchId: string | null }> {
  const floor = await scoped.floor.findFirst({
    where: { id: floorId },
    select: { id: true, branchId: true },
  });
  if (!floor || (active && !inBranch(active, floor.branchId))) throw floorNotFound();
  return floor;
}

/** `.catch` handler: a floor deleted between the check and the write is a foreign-key violation -> 400, not 500. */
export const floorGone = (e: unknown): never => {
  if (isForeignKeyViolation(e)) throw floorNotFound();
  throw e;
};
