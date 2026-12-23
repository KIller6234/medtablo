// /api/platform/field-schemas (СФ-1, СА-9, ADR 0049): the owner and the manager read and write. A
// change carries a reason and an expected version; the journal gets the schema code, the version and
// the number of fields, never the labels. The Excel routes save nothing: the browser parses the file
// (ADR 0004) and sends the matrix.
import {
  buildExcelTemplate,
  parseExcelRows,
  type ExcelTemplateReply,
  type ExcelValidateReply,
} from '@medtablo/shared';
import type { FastifyRequest } from 'fastify';
import { AppError, validate } from '../../http-errors.js';
import { platformGuard } from '../guard.js';
import type { PlatformModule } from '../modules.js';
import {
  createBody,
  listQuery,
  revisionParams,
  schemaIdParams,
  templateBody,
  updateBody,
  validateBody,
} from './schemas.js';
import { createSchema, getRevision, getSchema, listSchemas, updateSchema } from './service.js';

const WRITE_LIMIT = 256 * 1024;
const EXCEL_LIMIT = 2 * 1024 * 1024;

export const fieldSchemasModule: PlatformModule = (scope, { db, clientIp }) => {
  const any = { onRequest: platformGuard('owner', 'manager') };
  const write = { ...any, bodyLimit: WRITE_LIMIT };
  const who = (req: FastifyRequest, reason: string) => ({
    actor: req.platform!.user,
    ip: clientIp(req),
    reason,
    log: req.log,
  });

  scope.get('/field-schemas', any, async (req, reply) => {
    const { productCode } = validate(req).query(listQuery);
    reply.header('cache-control', 'no-store');
    return { items: await listSchemas(db, productCode, req.log) };
  });

  scope.get('/field-schemas/:id', any, async (req, reply) => {
    const { id } = validate(req).params(schemaIdParams);
    reply.header('cache-control', 'no-store');
    return getSchema(db, id, req.log);
  });

  scope.get('/field-schemas/:id/revisions/:version', any, async (req, reply) => {
    const { id, version } = validate(req).params(revisionParams);
    reply.header('cache-control', 'no-store');
    return getRevision(db, id, version, req.log);
  });

  scope.post('/field-schemas', write, async (req, reply) => {
    const body = validate(req).body(createBody);
    const created = await createSchema(db, who(req, body.reason), body);
    reply.header('cache-control', 'no-store');
    return reply.status(201).send(created);
  });

  scope.put('/field-schemas/:id', write, async (req, reply) => {
    const { id } = validate(req).params(schemaIdParams);
    const body = validate(req).body(updateBody);
    reply.header('cache-control', 'no-store');
    return updateSchema(db, who(req, body.reason), id, body);
  });

  scope.post(
    '/field-schemas/:id/excel-template',
    any,
    async (req, reply): Promise<ExcelTemplateReply> => {
      const { id } = validate(req).params(schemaIdParams);
      const { lang } = validate(req).body(templateBody.default({ lang: 'uk' }));
      const schema = await getSchema(db, id, req.log);
      reply.header('cache-control', 'no-store');
      return {
        fileName: `${schema.productCode}-${schema.code}-${lang}.xlsx`,
        ...buildExcelTemplate(schema.doc, lang),
      };
    },
  );

  scope.post(
    '/field-schemas/:id/excel-validate',
    { ...any, bodyLimit: EXCEL_LIMIT },
    async (req, reply): Promise<ExcelValidateReply> => {
      const { id } = validate(req).params(schemaIdParams);
      const { matrix } = validate(req).body(validateBody);
      const schema = await getSchema(db, id, req.log);
      if (schema.doc.fields.length === 0) {
        throw new AppError(409, 'schema_empty', 'У схемі немає полів');
      }
      const r = parseExcelRows(schema.doc, matrix);
      reply.header('cache-control', 'no-store');
      return {
        rowCount: r.rowCount,
        validCount: r.records.length,
        errors: r.errors,
        truncated: r.truncated,
      };
    },
  );
};
