import { z } from 'zod';
import { DAYS_COUNT } from './doctor.js';

/** Limits of the Excel import (ADR 0004); the client checks them early, the server enforces them. */
export const IMPORT_LIMITS = {
  /** Spreadsheet file, bytes (client check). */
  fileBytes: 2 * 1024 * 1024,
  /** Rows the parser looks at (client check). */
  scanRows: 5000,
  /** Doctor rows per import. */
  rows: 2000,
  /** One raw cell, characters. */
  cell: 1000,
  /** Zip guard of the client (ADR 0004): entries, total / per-entry uncompressed bytes, ratio. */
  zipEntries: 200,
  zipUncompressedBytes: 8 * 1024 * 1024,
  zipEntryBytes: 3 * 1024 * 1024,
  /** Entries above `zipRatioFromBytes` may not inflate more than `zipRatio` times. */
  zipRatio: 100,
  zipRatioFromBytes: 256 * 1024,
  /** Floor number written in a file (one range for the client cleaner and the server schema). */
  floorMin: -99,
  floorMax: 999,
  /** Issues listed in a response. */
  issues: 100,
  /** Doctors listed as "will be removed". */
  removedListed: 50,
  /** HTTP body of the two import routes. */
  bodyBytes: 2 * 1024 * 1024,
} as const;

export const IMPORT_ISSUE_CODES = [
  'too_many_rows',
  'header_not_found',
  'empty_file',
  'cell_too_long',
  'invalid_cell',
  'name_missing',
  'spec_missing',
  'field_invalid',
  'hours_invalid',
  'floor_invalid',
  'floor_unknown',
  'floor_defaulted',
  'duplicate_row',
] as const;
export type ImportIssueCode = (typeof IMPORT_ISSUE_CODES)[number];

const cellText = z.string().max(IMPORT_LIMITS.cell);

/** One spreadsheet row, already cleaned by the browser. The server treats it as hostile input. */
export const importRowSchema = z
  .object({
    /** Sheet row number, for messages only. */
    row: z.number().int().min(1).max(1_048_576),
    spec: cellText,
    name: cellText,
    cabinet: cellText,
    /** Floor number as written in the file; null = no value. */
    floor: z.number().int().min(IMPORT_LIMITS.floorMin).max(IMPORT_LIMITS.floorMax).nullable(),
    hours: z.array(cellText).length(DAYS_COUNT),
    note: cellText,
    /** true = the "немає прийому" marker was present; null = not stated. */
    isOff: z.literal(true).nullable(),
  })
  .strict();
export type ImportRow = z.infer<typeof importRowSchema>;

export const doctorImportRequestSchema = z
  .object({
    rows: z.array(importRowSchema).min(1).max(IMPORT_LIMITS.rows),
    deleteMissing: z.boolean().default(false),
    previewToken: z.string().length(64).optional(),
  })
  .strict();
export type DoctorImportRequest = z.input<typeof doctorImportRequestSchema>;

export const importIssueSchema = z.object({
  row: z.number().int().nullable(),
  field: z.string().optional(),
  code: z.enum(IMPORT_ISSUE_CODES),
  message: z.string(),
});
export type ImportIssue = z.infer<typeof importIssueSchema>;

export const importSummarySchema = z.object({
  total: z.number().int(),
  add: z.number().int(),
  update: z.number().int(),
  unchanged: z.number().int(),
  remove: z.number().int(),
  errors: z.number().int(),
  warnings: z.number().int(),
  limitExceeded: z.boolean(),
});
export type ImportSummary = z.infer<typeof importSummarySchema>;

export const doctorImportPreviewResponseSchema = z.object({
  previewToken: z.string(),
  summary: importSummarySchema,
  errors: z.array(importIssueSchema).max(IMPORT_LIMITS.issues),
  warnings: z.array(importIssueSchema).max(IMPORT_LIMITS.issues),
  issuesTruncated: z.boolean(),
  removed: z
    .array(z.object({ id: z.string(), name: z.string(), spec: z.string() }))
    .max(IMPORT_LIMITS.removedListed),
});
export type DoctorImportPreview = z.infer<typeof doctorImportPreviewResponseSchema>;

export const doctorImportResultSchema = z.object({
  add: z.number().int(),
  update: z.number().int(),
  unchanged: z.number().int(),
  remove: z.number().int(),
});
export type DoctorImportResult = z.infer<typeof doctorImportResultSchema>;
