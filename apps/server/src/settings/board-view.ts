import { toBoardView, type BoardView } from '@medtablo/shared';
import type { FastifyRequest } from 'fastify';
import { tenantDb } from '../auth/index.js';
import type { PrismaClient } from '../db.js';
import { AppError } from '../http-errors.js';
import { withConflictRetry } from '../tx-errors.js';
import { asObject } from './as-object.js';
import { ensureSettings } from './ensure.js';

const TX_TIMEOUT_MS = 8_000;

/** Rows per page and flip period as stored in `Settings.langRotation.boardView` (absent = not set). */
export const boardViewOf = (langRotation: unknown): BoardView | null =>
  toBoardView(asObject(langRotation).boardView);

const same = (a: BoardView | null, b: BoardView | null) =>
  a === b ||
  (a !== null && b !== null && a.rowsPerPage === b.rowsPerPage && a.pageSeconds === b.pageSeconds);

/**
 * Sets the two numbers and keeps every other key of the column (rotation, ticker, night switch).
 * Serializable with a conflict retry, like the other writers of this column. Saving the same
 * values writes nothing.
 */
export async function setBoardView(
  req: FastifyRequest,
  db: PrismaClient,
  value: BoardView | null,
): Promise<{ prev: BoardView | null; changed: boolean }> {
  const attempt = () =>
    tenantDb(req, db).$transaction(
      async (tx) => {
        const row = await tx.settings.findFirst({ select: { langRotation: true } });
        const prev = boardViewOf(row?.langRotation);
        if (same(prev, value)) return { prev, changed: false };
        await ensureSettings(tx);
        const fresh = await tx.settings.findFirst({ select: { langRotation: true } });
        // The stored column is JSON written by this server: its values are JSON by construction.
        const rest = Object.fromEntries(
          Object.entries(asObject(fresh?.langRotation)).filter(([k]) => k !== 'boardView'),
        ) as Record<string, string>;
        const { count } = await tx.settings.updateMany({
          where: {},
          data: { langRotation: value === null ? rest : { ...rest, boardView: value } },
        });
        if (count !== 1)
          throw new AppError(409, 'write_conflict', 'Дані змінилися одночасно, повторіть дію');
        return { prev, changed: true };
      },
      { isolationLevel: 'Serializable', timeout: TX_TIMEOUT_MS },
    );
  return withConflictRetry(attempt);
}
