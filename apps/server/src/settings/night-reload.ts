import { toNightReload } from '@medtablo/shared';
import type { FastifyRequest } from 'fastify';
import { tenantDb } from '../auth/index.js';
import type { PrismaClient } from '../db.js';
import { AppError } from '../http-errors.js';
import { withConflictRetry } from '../tx-errors.js';
import { asObject } from './as-object.js';
import { ensureSettings } from './ensure.js';

const TX_TIMEOUT_MS = 8_000;

/** The switch of the nightly board reload as stored in `Settings.langRotation` (absent = on). */
export const nightReloadOf = (langRotation: unknown): boolean =>
  toNightReload(asObject(langRotation).nightReload);

/**
 * Sets the switch and keeps every other key of the column (rotation, ticker). Serializable with a
 * conflict retry, like the other writers of this column. Saving the same value writes nothing.
 */
export async function setNightReload(
  req: FastifyRequest,
  db: PrismaClient,
  value: boolean,
): Promise<{ prev: boolean; changed: boolean }> {
  const attempt = () =>
    tenantDb(req, db).$transaction(
      async (tx) => {
        const row = await tx.settings.findFirst({ select: { langRotation: true } });
        const prev = nightReloadOf(row?.langRotation);
        if (prev === value) return { prev, changed: false };
        await ensureSettings(tx);
        const fresh = await tx.settings.findFirst({ select: { langRotation: true } });
        const { count } = await tx.settings.updateMany({
          where: {},
          data: { langRotation: { ...asObject(fresh?.langRotation), nightReload: value } },
        });
        if (count !== 1)
          throw new AppError(409, 'write_conflict', 'Дані змінилися одночасно, повторіть дію');
        return { prev, changed: true };
      },
      { isolationLevel: 'Serializable', timeout: TX_TIMEOUT_MS },
    );
  return withConflictRetry(attempt);
}
