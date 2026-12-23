// The field schemas of the products (СФ-1, СА-9, ADR 0049): versions, history, the change rule.
import {
  diffSchemas,
  EMPTY_FIELD_SCHEMA,
  FIELD_LIMITS,
  fieldSchemaDocSchema,
  type FieldSchemaDetail,
  type FieldSchemaDoc,
  type FieldSchemaRevisionDetail,
  type FieldSchemaSummary,
} from '@medtablo/shared';
import type { PrismaClient } from '../../db.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { AppError } from '../../http-errors.js';
import { isForeignKeyViolation, isUniqueViolation, withConflictRetry } from '../../tx-errors.js';
import { writePlatformAudit } from '../audit.js';
import type { PlatformActor } from '../roles.js';

export interface Change {
  actor: PlatformActor;
  ip: string | null;
  reason: string;
  log?: Warn;
}

const notFound = () => new AppError(404, 'not_found', 'Схему не знайдено');
const TX = { isolationLevel: 'Serializable', timeout: 15_000 } as const;

export interface Warn {
  warn(obj: object, msg: string): void;
}

/**
 * A stored document that no longer parses is treated as empty: the editor can still replace it. The
 * fact is logged (never the content), so a damaged row is noticed.
 */
export function readDoc(raw: unknown, log?: Warn, where?: string): FieldSchemaDoc {
  const r = fieldSchemaDocSchema.safeParse(raw);
  if (r.success) return r.data;
  log?.warn({ where }, 'field schema: stored document does not parse, treated as empty');
  return EMPTY_FIELD_SCHEMA;
}

type Row = {
  id: string;
  productCode: string;
  code: string;
  name: string;
  version: number;
  doc: unknown;
  updatedAt: Date;
  updatedBy: string;
};
const summary = (r: Row, log?: Warn): FieldSchemaSummary => ({
  id: r.id,
  productCode: r.productCode,
  code: r.code,
  name: r.name,
  version: r.version,
  fieldCount: readDoc(r.doc, log, r.code).fields.length,
  updatedAt: r.updatedAt.toISOString(),
  updatedBy: r.updatedBy,
});
const brief = (r: Pick<Row, 'code' | 'version' | 'doc'>) => ({
  schema: r.code,
  version: r.version,
  fields: readDoc(r.doc).fields.length,
});

export async function listSchemas(db: PrismaClient, productCode?: string, log?: Warn) {
  const rows = await db.fieldSchema.findMany({
    ...(productCode ? { where: { productCode } } : {}),
    orderBy: [{ productCode: 'asc' }, { code: 'asc' }],
    take: 500,
  });
  return rows.map((r) => summary(r, log));
}

export async function getSchema(
  db: PrismaClient,
  id: string,
  log?: Warn,
): Promise<FieldSchemaDetail> {
  const row = await db.fieldSchema.findUnique({
    where: { id },
    include: {
      revisions: {
        orderBy: { version: 'desc' },
        take: FIELD_LIMITS.revisionsKept,
        select: { version: true, reason: true, updatedBy: true, createdAt: true },
      },
    },
  });
  if (!row) throw notFound();
  return {
    ...summary(row, log),
    doc: readDoc(row.doc, log, row.code),
    revisions: row.revisions.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })),
  };
}

export async function getRevision(
  db: PrismaClient,
  id: string,
  version: number,
  log?: Warn,
): Promise<FieldSchemaRevisionDetail> {
  const r = await db.fieldSchemaRevision.findUnique({
    where: { schemaId_version: { schemaId: id, version } },
  });
  if (!r) throw new AppError(404, 'not_found', 'Версію не знайдено');
  return {
    version: r.version,
    reason: r.reason,
    updatedBy: r.updatedBy,
    createdAt: r.createdAt.toISOString(),
    doc: readDoc(r.doc, log, `revision ${version}`),
  };
}

const json = (doc: FieldSchemaDoc) => doc as unknown as Prisma.InputJsonValue;

export async function createSchema(
  db: PrismaClient,
  change: Change,
  input: { productCode: string; code: string; name: string; doc: FieldSchemaDoc },
): Promise<FieldSchemaDetail> {
  try {
    const id = await withConflictRetry(() =>
      db.$transaction(async (tx) => {
        const count = await tx.fieldSchema.count({ where: { productCode: input.productCode } });
        if (count >= FIELD_LIMITS.schemasPerProduct) {
          throw new AppError(409, 'schema_limit', 'Забагато схем для цього продукту');
        }
        const created = await tx.fieldSchema.create({
          data: {
            productCode: input.productCode,
            code: input.code,
            name: input.name,
            doc: json(input.doc),
            version: 1,
            updatedBy: change.actor.email,
          },
        });
        await tx.fieldSchemaRevision.create({
          data: {
            schemaId: created.id,
            version: 1,
            doc: json(input.doc),
            reason: change.reason,
            updatedBy: change.actor.email,
          },
        });
        await writePlatformAudit(tx, {
          actor: change.actor,
          ip: change.ip,
          reason: change.reason,
          action: 'field_schema.create',
          entity: 'field_schema',
          entityId: created.id,
          after: { ...brief(created), product: created.productCode },
        });
        return created.id;
      }, TX),
    );
    return await getSchema(db, id, change.log);
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new AppError(409, 'code_taken', 'Схема з таким кодом у цьому продукті вже є');
    }
    if (isForeignKeyViolation(err))
      throw new AppError(404, 'product_not_found', 'Продукт не знайдено');
    throw err;
  }
}

export async function updateSchema(
  db: PrismaClient,
  change: Change,
  id: string,
  input: { name: string; doc: FieldSchemaDoc; expectedVersion: number; confirmWarnings: boolean },
): Promise<FieldSchemaDetail> {
  await withConflictRetry(() =>
    db.$transaction(async (tx) => {
      const cur = await tx.fieldSchema.findUnique({ where: { id } });
      if (!cur) throw notFound();
      if (cur.version !== input.expectedVersion) {
        throw new AppError(409, 'version_conflict', 'Схему вже змінили, оновіть сторінку', {
          currentVersion: cur.version,
        });
      }
      const prev = readDoc(cur.doc, change.log, cur.code);
      const older = await tx.fieldSchemaRevision.findMany({
        where: { schemaId: id },
        orderBy: { version: 'desc' },
        take: FIELD_LIMITS.revisionsKept,
        select: { doc: true },
      });
      const retired = older.map((r) => readDoc(r.doc, change.log, cur.code));
      const { errors, warnings } = diffSchemas(prev, input.doc, retired);
      if (errors.length > 0) {
        throw new AppError(
          400,
          'schema_change_forbidden',
          'Тип наявного або раніше видаленого ключа змінювати не можна: візьміть інший ключ',
          errors,
        );
      }
      if (JSON.stringify(prev) === JSON.stringify(input.doc) && cur.name === input.name) {
        throw new AppError(409, 'nothing_changed', 'Змін немає');
      }
      if (warnings.length > 0 && !input.confirmWarnings) {
        throw new AppError(
          409,
          'schema_warnings',
          'Зміна може приховати або знецінити дані',
          warnings,
        );
      }
      const version = cur.version + 1;
      const updated = await tx.fieldSchema.update({
        where: { id },
        data: {
          name: input.name,
          doc: json(input.doc),
          version,
          updatedBy: change.actor.email,
        },
      });
      await tx.fieldSchemaRevision.create({
        data: {
          schemaId: id,
          version,
          doc: json(input.doc),
          reason: change.reason,
          updatedBy: change.actor.email,
        },
      });
      await tx.fieldSchemaRevision.deleteMany({
        where: { schemaId: id, version: { lte: version - FIELD_LIMITS.revisionsKept } },
      });
      await writePlatformAudit(tx, {
        actor: change.actor,
        ip: change.ip,
        reason: change.reason,
        action: 'field_schema.update',
        entity: 'field_schema',
        entityId: id,
        before: brief(cur),
        after: { ...brief(updated), warnings: warnings.length },
      });
    }, TX),
  );
  return getSchema(db, id, change.log);
}
