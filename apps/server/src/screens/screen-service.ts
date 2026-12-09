import type { ScreenPatch } from '@medtablo/shared';
import type { tenantDb } from '../auth/index.js';
import { assertFloor, floorGone } from '../floors/lookup.js';
import { AppError } from '../http-errors.js';
import { SCREEN_SELECT } from './present.js';

export const screenNotFound = () => new AppError(404, 'not_found', 'Екран не знайдено');

/**
 * Renames / moves a screen. Check and write share one transaction. `floorChanged` is true when the
 * screen is now on another floor than before (its open socket must reconnect).
 */
export function patchScreen(scoped: ReturnType<typeof tenantDb>, id: string, body: ScreenPatch) {
  return scoped
    .$transaction(async (tx) => {
      if (body.floorId) await assertFloor(tx, body.floorId);
      const before =
        body.floorId !== undefined
          ? await tx.screen.findFirst({ where: { id }, select: { floorId: true } })
          : null;
      // A DELETE that commits between the lookup and the write leaves nothing to update.
      const { count } = await tx.screen.updateMany({ where: { id }, data: body });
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
export function unpairScreen(scoped: ReturnType<typeof tenantDb>, id: string) {
  return scoped.$transaction(async (tx) => {
    const before = await tx.screen.findFirst({ where: { id }, select: { tokenHash: true } });
    if (!before) throw screenNotFound();
    const { count } = await tx.screen.updateMany({
      where: { id, tokenHash: { not: null } },
      data: { tokenHash: null },
    });
    const row = await tx.screen.findFirstOrThrow({ where: { id }, select: SCREEN_SELECT });
    return { row, wasPaired: count > 0, oldHash: count > 0 ? before.tokenHash : null };
  });
}
