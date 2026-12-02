import {
  doctorImportPreviewResponseSchema,
  doctorImportResultSchema,
  type DoctorImportPreview,
  type DoctorImportResult,
  type ImportRow,
} from '@medtablo/shared';
import { request } from './client.js';

export const previewImport = (
  rows: ImportRow[],
  deleteMissing: boolean,
): Promise<DoctorImportPreview> =>
  request('POST', '/api/doctors/import/preview', {
    body: { rows, deleteMissing },
    schema: doctorImportPreviewResponseSchema,
  });

export const commitImport = (
  rows: ImportRow[],
  deleteMissing: boolean,
  previewToken: string,
): Promise<DoctorImportResult> =>
  request('POST', '/api/doctors/import', {
    body: { rows, deleteMissing, previewToken },
    schema: doctorImportResultSchema,
  });
