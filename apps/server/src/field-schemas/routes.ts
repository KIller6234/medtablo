// The cabinet side of the field schemas (СФ-1, ADR 0049). Every signed-in user of a clinic reads the
// schemas of a product the clinic has an access to, with its own fields; the administrator and the owner
// replace the own fields (at most 10 per product, `x_` keys, never required). The platform schemas are a
// platform table: they are read through the plain client on purpose, for the product of the clinic only.
//   GET /api/field-schemas/:productCode
//   PUT /api/field-schemas/:productCode/custom-fields
import {
  customFieldSchema,
  customFieldsInputSchema,
  diffSchemas,
  FIELD_LIMITS,
  type CabinetFieldSchemas,
  type FieldDefinition,
} from '@medtablo/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { guard, tenantDb } from '../auth/index.js';
import type { PrismaClient } from '../db.js';
import type { Prisma } from '../generated/prisma/client.js';
import { AppError, validate } from '../http-errors.js';
import { readDoc } from '../platform/field-schemas/service.js';
import { withConflictRetry } from '../tx-errors.js';

const BODY_LIMIT = 64 * 1024;
const params = z.strictObject({
  productCode: z
    .string()
    .min(1)
    .max(32)
    .regex(/^[A-Za-z0-9_-]+$/),
});
const notAvailable = () =>
  new AppError(404, 'product_not_available', 'Цей продукт недоступний для закладу');

export function registerFieldSchemaRoutes(app: FastifyInstance, deps: { db: PrismaClient }): void {
  const { db } = deps;

  /** The clinic must have an access to the product that is not closed (the tenant client scopes it). */
  async function assertProduct(req: FastifyRequest, productCode: string): Promise<void> {
    const access = await tenantDb(req, db).entitlement.findFirst({
      where: { productCode, status: { not: 'closed' } },
      select: { id: true },
    });
    if (!access) throw notAvailable();
  }

  const readCustom = async (
    req: FastifyRequest,
    productCode: string,
  ): Promise<FieldDefinition[]> => {
    const rows = await tenantDb(req, db).customField.findMany({
      where: { productCode },
      orderBy: [{ sortOrder: 'asc' }, { key: 'asc' }],
      take: FIELD_LIMITS.customPerProduct,
      select: { definition: true },
    });
    // A damaged row is skipped, never served to the form (and logged without its content).
    return rows.flatMap((r) => {
      const parsed = customFieldSchema.safeParse(r.definition);
      if (parsed.success) return [parsed.data];
      req.log.warn({ productCode }, 'custom field: stored definition does not parse, skipped');
      return [];
    });
  };

  app.get('/api/field-schemas/:productCode', { onRequest: guard() }, async (req, reply) => {
    const { productCode } = validate(req).params(params);
    await assertProduct(req, productCode);
    const schemas = await db.fieldSchema.findMany({
      where: { productCode },
      orderBy: { code: 'asc' },
      take: FIELD_LIMITS.schemasPerProduct,
      select: { code: true, name: true, version: true, doc: true },
    });
    const body: CabinetFieldSchemas = {
      productCode,
      schemas: schemas.map((s) => ({
        code: s.code,
        name: s.name,
        version: s.version,
        fields: readDoc(s.doc, req.log, s.code).fields,
      })),
      customFields: await readCustom(req, productCode),
      customLimit: FIELD_LIMITS.customPerProduct,
    };
    reply.header('cache-control', 'no-store');
    return body;
  });

  app.put(
    '/api/field-schemas/:productCode/custom-fields',
    { onRequest: guard('admin'), bodyLimit: BODY_LIMIT },
    async (req, reply) => {
      const { productCode } = validate(req).params(params);
      const { fields, confirmWarnings } = validate(req).body(customFieldsInputSchema);
      await assertProduct(req, productCode);
      const scoped = tenantDb(req, db);
      const organizationId = req.auth!.user.organizationId;
      let warned = 0;
      await withConflictRetry(() =>
        scoped.$transaction(
          async (tx) => {
            // The same change rule as for the platform schemas (ADR 0049): a type never changes,
            // a removed field or a tighter limit needs a confirmation.
            const rows = await tx.customField.findMany({
              where: { productCode },
              select: { definition: true },
              take: FIELD_LIMITS.customPerProduct,
            });
            const prev = rows.flatMap((r) => {
              const p = customFieldSchema.safeParse(r.definition);
              return p.success ? [p.data] : [];
            });
            const { errors, warnings } = diffSchemas({ fields: prev }, { fields });
            if (errors.length > 0) {
              throw new AppError(
                400,
                'schema_change_forbidden',
                'Тип наявного поля змінювати не можна: видаліть його й додайте нове з іншим ключем',
                errors,
              );
            }
            if (warnings.length > 0 && !confirmWarnings) {
              throw new AppError(
                409,
                'schema_warnings',
                'Зміна може приховати або знецінити дані',
                warnings,
              );
            }
            warned = warnings.length;
            await tx.customField.deleteMany({ where: { productCode } });
            for (const [i, f] of fields.entries()) {
              await tx.customField.create({
                // The tenant client sets organizationId again from the session.
                data: {
                  organizationId,
                  productCode,
                  key: f.key,
                  definition: f as unknown as Prisma.InputJsonValue,
                  sortOrder: i,
                },
                select: { id: true },
              });
            }
          },
          { isolationLevel: 'Serializable' },
        ),
      );
      req.audit = {
        entity: 'custom-fields',
        action: 'customfields.replace',
        entityId: productCode,
        details: { productCode, fields: fields.map((f) => `${f.key}:${f.type}`), warnings: warned },
      };
      reply.header('cache-control', 'no-store');
      return {
        customFields: await readCustom(req, productCode),
        customLimit: FIELD_LIMITS.customPerProduct,
      };
    },
  );
}
