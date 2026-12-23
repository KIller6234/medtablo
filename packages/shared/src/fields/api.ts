// Contracts of the field-schema routes (ADR 0049) shared by the server and the superadmin.
import type { FieldDefinition, FieldSchemaDoc, SchemaChangeIssue } from './schema.js';
import type { ExcelIssue } from './excel.js';

export interface FieldSchemaSummary {
  id: string;
  productCode: string;
  code: string;
  name: string;
  version: number;
  fieldCount: number;
  updatedAt: string;
  updatedBy: string;
}
export interface FieldSchemaRevisionInfo {
  version: number;
  reason: string;
  updatedBy: string;
  createdAt: string;
}
export interface FieldSchemaDetail extends FieldSchemaSummary {
  doc: FieldSchemaDoc;
  revisions: FieldSchemaRevisionInfo[];
}
export interface FieldSchemaRevisionDetail extends FieldSchemaRevisionInfo {
  doc: FieldSchemaDoc;
}
export interface FieldSchemaList {
  items: FieldSchemaSummary[];
}
export interface ExcelTemplateReply {
  fileName: string;
  data: string[][];
  hints: string[][];
}
export interface ExcelValidateReply {
  rowCount: number;
  validCount: number;
  errors: ExcelIssue[];
  truncated: boolean;
}
export type { SchemaChangeIssue };

/** The cabinet view (GET /api/field-schemas/:productCode). */
export interface CabinetFieldSchemas {
  productCode: string;
  schemas: { code: string; name: string; version: number; fields: FieldDefinition[] }[];
  customFields: FieldDefinition[];
  customLimit: number;
}
