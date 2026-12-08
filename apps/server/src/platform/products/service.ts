// The product catalogue (ДП-1). Withdrawing a product never touches accesses already granted: only
// new grants ask for `on_sale`.
import type { PrismaClient } from '../../db.js';
import { withConflictRetry } from '../../tx-errors.js';
import { writePlatformAudit } from '../audit.js';
import { notFound, type Change } from '../clients/context.js';
import type { ProductBody } from './schemas.js';

const SELECT = { name: true, description: true, status: true } as const;

export const listProducts = (db: PrismaClient) =>
  db.product.findMany({
    orderBy: [{ createdAt: 'asc' }, { code: 'asc' }],
    select: { code: true, ...SELECT },
  });

/** Serializable, so the journalled `before` is the value this change really replaced. */
export async function updateProduct(
  db: PrismaClient,
  change: Change,
  code: string,
  { name, description, status }: Omit<ProductBody, 'reason'>,
): Promise<void> {
  const next = { name, description, status };
  await withConflictRetry(() =>
    db.$transaction(
      async (tx) => {
        const current = await tx.product.findUnique({ where: { code }, select: SELECT });
        if (!current) throw notFound('Продукт не знайдено');
        const changed = (Object.keys(next) as (keyof typeof next)[]).filter(
          (key) => current[key] !== next[key],
        );
        if (changed.length === 0) return;
        await tx.product.update({ where: { code }, data: next });
        await writePlatformAudit(tx, {
          ...change,
          action: 'product.update',
          entity: 'product',
          entityId: code,
          before: Object.fromEntries(changed.map((key) => [key, current[key]])),
          after: Object.fromEntries(changed.map((key) => [key, next[key]])),
        });
      },
      { isolationLevel: 'Serializable' },
    ),
  );
}
