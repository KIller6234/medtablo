// Adapter around `read-excel-file` (ADR 0004). Loaded lazily: the library lives in its own chunk.
// `universal` entry on purpose (no Worker of its own). The library's `fflate` is aliased to the
// synchronous, limit-checked `fflate-sync.ts`, so no blob: Worker is ever created (CSP, ADR 0004 §1).
// Swapping the library is a change in this file only.
import { readSheet } from 'read-excel-file/universal';
import { IMPORT_LIMITS, parseScheduleMatrix, type ParseResult } from '@medtablo/shared';
import type { FileError } from './errors.js';
import { setUnzipLimits, ZipLimitError } from '../../../lib/zip/fflate-sync.js';
import { EXCEL_LIMITS, guardZip } from './zip-guard.js';

// The `fflate` alias reads with the limits of this import (ADR 0004).
setUnzipLimits(EXCEL_LIMITS);

export type ReadOutcome = { ok: true; result: ParseResult } | { ok: false; error: FileError };

const fail = (code: FileError['code']): ReadOutcome => ({ ok: false, error: { code } });

/** Checks the file, reads the FIRST sheet and turns it into import rows. Never throws. */
export async function readScheduleFile(file: File): Promise<ReadOutcome> {
  if (!/\.xlsx$/i.test(file.name)) return fail('wrong_extension');
  if (file.size === 0) return fail('file_empty');
  if (file.size > IMPORT_LIMITS.fileBytes) return fail('file_too_large');
  try {
    const buffer = await file.arrayBuffer();
    const verdict = guardZip(new Uint8Array(buffer));
    if (verdict !== 'ok') return fail(verdict);
    const matrix = await readSheet(buffer);
    return { ok: true, result: parseScheduleMatrix(matrix) };
  } catch (e) {
    return fail(e instanceof ZipLimitError ? 'zip_unsafe' : 'unreadable');
  }
}
