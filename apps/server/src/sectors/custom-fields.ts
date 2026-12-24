import { customFieldSchema, validateRecord, type FieldDefinition } from '@medtablo/shared';
import type { tenantDb } from '../auth/index.js';
import { AppError } from '../http-errors.js';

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

/** Own fields are checked by the same validator as the Excel rows; an unknown key is an error. */
export function checkExtra(
  custom: FieldDefinition[],
  extra: Record<string, unknown> | undefined,
): Record<string, unknown> {
  if (!extra || Object.keys(extra).length === 0) return {};
  const r = validateRecord({ v: 1, fields: custom }, extra);
  if (!r.ok) {
    throw new AppError(
      400,
      'validation_error',
      'Некоректні власні поля',
      r.errors.map((e) => ({ in: 'body', path: `extra.${e.key}`, message: e.code })),
    );
  }
  return r.values;
}
