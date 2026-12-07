// Adapter around `read-excel-file` (ADR 0004). Loaded lazily: the library lives in its own chunk.
// `universal` entry on purpose (no Worker of its own). The library's `fflate` is aliased to the
// synchronous, limit-checked `fflate-sync.ts`, so no blob: Worker is ever created (CSP, ADR 0004 §1).
// Swapping the library is a change in this file only.
import { readSheet } from 'read-excel-file/universal';
import { IMPORT_LIMITS, parseScheduleMatrix, type ParseResult } from '@medtablo/shared';
import type { FileError } from './errors.js';
import { guardZip } from './zip-guard.js';

export type ReadOutcome = { ok: true; result: ParseResult } | { ok: false; error: FileError };

// By name, not `instanceof`: the dev optimizer may load a second copy of the alias module, whose
// ZipLimitError class is a different object.
const isZipLimitError = (e: unknown) => e instanceof Error && e.name === 'ZipLimitError';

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
    return fail(isZipLimitError(e) ? 'zip_unsafe' : 'unreadable');
  }
}
