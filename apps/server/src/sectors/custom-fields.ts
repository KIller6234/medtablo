import { customFieldSchema, type FieldDefinition } from '@medtablo/shared';
import type { tenantDb } from '../auth/index.js';

/** The own fields (`x_…`) a client defined for a product; a damaged definition is skipped. */
export async function customFieldsOf(
  db: Pick<ReturnType<typeof tenantDb>, 'customField'>,
  productCode: string,
): Promise<FieldDefinition[]> {
  const rows = await db.customField.findMany({
    where: { productCode },
    orderBy: [{ sortOrder: 'asc' }, { key: 'asc' }],
    take: 10,
    select: { definition: true },
  });
  return rows.flatMap((r) => {
    const p = customFieldSchema.safeParse(r.definition);
    return p.success ? [p.data] : [];
  });
}
