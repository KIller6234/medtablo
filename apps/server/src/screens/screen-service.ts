import type { ScreenPatch } from '@medtablo/shared';
import type { tenantDb } from '../auth/index.js';
import { assertFloor, floorGone } from '../floors/lookup.js';
import { AppError } from '../http-errors.js';
import { SCREEN_SELECT } from './present.js';

export const screenNotFound = () => new AppError(404, 'not_found', 'Екран не знайдено');

/** Renames / moves a screen. Check and write share one transaction. */
export function patchScreen(scoped: ReturnType<typeof tenantDb>, id: string, body: ScreenPatch) {
  return scoped
    .$transaction(async (tx) => {
      if (body.floorId) await assertFloor(tx, body.floorId);
      // A DELETE that commits between the lookup and the write leaves nothing to update.
      const { count } = await tx.screen.updateMany({ where: { id }, data: body });
      if (count === 0) throw screenNotFound();
      return tx.screen.findFirstOrThrow({ where: { id }, select: SCREEN_SELECT });
    })
    .catch(floorGone);
}
