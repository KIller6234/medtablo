import { IMPORT_LIMITS } from '@medtablo/shared';
import { inspectZip, type ZipLimits } from '../../../lib/zip/guard.js';

export type ZipVerdict = 'ok' | 'not_xlsx' | 'zip_unsafe';

export const EXCEL_LIMITS: ZipLimits = {
  entries: IMPORT_LIMITS.zipEntries,
  entryBytes: IMPORT_LIMITS.zipEntryBytes,
  totalBytes: IMPORT_LIMITS.zipUncompressedBytes,
  ratio: IMPORT_LIMITS.zipRatio,
  ratioFromBytes: IMPORT_LIMITS.zipRatioFromBytes,
};

/**
 * The Excel verdict on top of the generic zip guard (`lib/zip/guard.ts`): runs before the Excel
 * library inflates anything. A zip that is not an archive at all, or has no workbook, is
 * `not_xlsx`; anything dangerous is `zip_unsafe`.
 */
export function guardZip(bytes: Uint8Array): ZipVerdict {
  const r = inspectZip(bytes, EXCEL_LIMITS);
  if (!r.ok) return r.reason === 'not_zip' ? 'not_xlsx' : 'zip_unsafe';
  return r.entries.some((e) => e.name === 'xl/workbook.xml') ? 'ok' : 'not_xlsx';
}
