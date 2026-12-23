// The field-schema API (server: apps/server/src/platform/field-schemas, ADR 0049).
import { fieldSchemaDocSchema, type FieldSchemaDoc } from '@medtablo/shared';
import { z } from 'zod';
import { request } from './client.js';

const summarySchema = z.object({
  id: z.string(),
  productCode: z.string(),
  code: z.string(),
  name: z.string(),
  version: z.number().int(),
  fieldCount: z.number().int(),
  updatedAt: z.string(),
  updatedBy: z.string(),
});
const revisionInfo = z.object({
  version: z.number().int(),
  reason: z.string(),
  updatedBy: z.string(),
  createdAt: z.string(),
});
const detailSchema = summarySchema.extend({
  doc: fieldSchemaDocSchema,
  revisions: z.array(revisionInfo),
});
const revisionSchema = revisionInfo.extend({ doc: fieldSchemaDocSchema });
const templateSchema = z.object({
  fileName: z.string(),
  data: z.array(z.array(z.string())),
  hints: z.array(z.array(z.string())),
});

export type SchemaSummary = z.infer<typeof summarySchema>;
export type SchemaDetail = z.infer<typeof detailSchema>;
export type SchemaRevision = z.infer<typeof revisionSchema>;
export type ExcelTemplate = z.infer<typeof templateSchema>;

const BASE = '/api/platform/field-schemas';
const at = (id: string) => `${BASE}/${encodeURIComponent(id)}`;

export const listSchemas = (signal: AbortSignal) =>
  request('GET', BASE, { schema: z.object({ items: z.array(summarySchema) }), signal });

export const getSchema = (id: string, signal?: AbortSignal) =>
  request('GET', at(id), { schema: detailSchema, ...(signal ? { signal } : {}) });

export const getRevision = (id: string, version: number) =>
  request('GET', `${at(id)}/revisions/${version}`, { schema: revisionSchema });

export const createSchema = (body: {
  productCode: string;
  code: string;
  name: string;
  doc: FieldSchemaDoc;
  reason: string;
}) => request('POST', BASE, { body, schema: detailSchema });

export const updateSchema = (
  id: string,
  body: {
    name: string;
    doc: FieldSchemaDoc;
    expectedVersion: number;
    confirmWarnings: boolean;
    reason: string;
  },
) => request('PUT', at(id), { body, schema: detailSchema });

export const excelTemplate = (id: string, lang: 'uk' | 'en') =>
  request('POST', `${at(id)}/excel-template`, { body: { lang }, schema: templateSchema });
