import type { ScreenPatch } from '@medtablo/shared';
import type { tenantDb } from '../auth/index.js';
import { assertFloor, floorGone, floorNotFound } from '../floors/lookup.js';
import { AppError } from '../http-errors.js';
import type { BranchScope } from '../switcher/active-branch.js';
import { SCREEN_SELECT } from './present.js';

export const screenNotFound = () => new AppError(404, 'not_found', 'Екран не знайдено');

/** A limited account (КК-6) cannot bind a screen to "all floors": it would show foreign branches. */
export const allFloorsForbidden = () =>
  new AppError(
    403,
    'branch_forbidden',
    'Ваш доступ обмежений філіями: виберіть поверх своєї філії',
  );

/**
 * The screens a limited account may see and change: bound to a floor of its branches, and not
 * assigned to a foreign branch. A screen of all floors shows every branch, so it is not among them.
 */
export async function screenWhere(
  scoped: Pick<ReturnType<typeof tenantDb>, 'floor'>,
  scope: BranchScope | null,
) {
  if (!scope) return {};
  const floors = await scoped.floor.findMany({ where: scope.rows, select: { id: true } });
  return {
    floorId: { in: floors.map((f) => f.id) },
    OR: [{ branchId: null }, { branchId: { in: scope.ids } }],
  };
}

/** The target floor of a limited account: one of its own branches, never "all floors". */
export async function assertScreenFloor(
  scoped: Pick<ReturnType<typeof tenantDb>, 'floor'>,
  floorId: string | null,
  scope: BranchScope | null,
): Promise<void> {
  if (!scope) {
    if (floorId) await assertFloor(scoped, floorId);
    return;
  }
  if (!floorId) throw allFloorsForbidden();
  const found = await scoped.floor.findFirst({
    where: { id: floorId, ...scope.rows },
    select: { id: true },
  });
  if (!found) throw floorNotFound();
}

/**
 * Renames / moves a screen. Check and write share one transaction. `floorChanged` is true when the
 * screen is now on another floor than before (its open socket must reconnect).
 */
export function patchScreen(
  scoped: ReturnType<typeof tenantDb>,
  id: string,
  body: ScreenPatch,
  scope: BranchScope | null = null,
) {
  return scoped
    .$transaction(async (tx) => {
      const own = await screenWhere(tx, scope);
      // A foreign screen is "not found" before anything about the body is checked.
      if (scope && !(await tx.screen.findFirst({ where: { id, ...own }, select: { id: true } }))) {
        throw screenNotFound();
      }
      if (body.floorId !== undefined) await assertScreenFloor(tx, body.floorId, scope);
      const before =
        body.floorId !== undefined
          ? await tx.screen.findFirst({ where: { id }, select: { floorId: true } })
          : null;
      // A DELETE that commits between the lookup and the write leaves nothing to update.
      const { count } = await tx.screen.updateMany({ where: { id, ...own }, data: body });
      if (count === 0) throw screenNotFound();
      const row = await tx.screen.findFirstOrThrow({ where: { id }, select: SCREEN_SELECT });
      return { row, floorChanged: before !== null && before.floorId !== row.floorId };
    })
    .catch(floorGone);
}

/**
 * Unpair: the token hash is cleared, the row (name, floor, history) stays. One guarded write, so
 * of parallel calls exactly one has `wasPaired`. `oldHash` lets the caller forget the token.
 */
export function unpairScreen(
  scoped: ReturnType<typeof tenantDb>,
  id: string,
  scope: BranchScope | null = null,
) {
  return scoped.$transaction(async (tx) => {
    const own = await screenWhere(tx, scope);
    const before = await tx.screen.findFirst({
      where: { id, ...own },
      select: { tokenHash: true },
    });
    if (!before) throw screenNotFound();
    const { count } = await tx.screen.updateMany({
      where: { id, tokenHash: { not: null } },
      data: { tokenHash: null },
    });
    const row = await tx.screen.findFirstOrThrow({ where: { id }, select: SCREEN_SELECT });
    return { row, wasPaired: count > 0, oldHash: count > 0 ? before.tokenHash : null };
  });
}
