// Reading and writing .xlsx for the education timetable (ADR 0051, ADR 0004). The libraries are loaded on use, in
// their own chunks; the file is checked (size, zip guard) before it is read and nothing in it is evaluated.
import { IMPORT_LIMITS } from '@medtablo/shared';
import { guardZip } from '../schedule/excel/zip-guard.js';

export type MatrixResult =
  | { ok: true; matrix: unknown[][] }
  | {
      ok: false;
      code: 'wrong_extension' | 'file_empty' | 'file_too_large' | 'zip_unsafe' | 'unreadable';
    };

const isZipLimitError = (e: unknown) => e instanceof Error && e.name === 'ZipLimitError';

/** The first sheet as a matrix of strings and numbers (a date or a boolean becomes text; nothing is a formula). */
export async function readMatrixFile(
  file: File,
  options: { times?: boolean; dates?: boolean } = {},
): Promise<MatrixResult> {
  if (!/\.xlsx$/i.test(file.name)) return { ok: false, code: 'wrong_extension' };
  if (file.size === 0) return { ok: false, code: 'file_empty' };
  if (file.size > IMPORT_LIMITS.fileBytes) return { ok: false, code: 'file_too_large' };
  try {
    const buffer = await file.arrayBuffer();
    if (guardZip(new Uint8Array(buffer)) !== 'ok') return { ok: false, code: 'zip_unsafe' };
    const { readSheet } = await import('read-excel-file/universal');
    const sheet = await readSheet(buffer);
    const matrix = sheet.map((row) =>
      row.map((cell): unknown => {
        if (cell === null || cell === undefined) return null;
        if (cell instanceof Date) {
          // A cell Excel stored as a time of day (the date part is 1899/1900) is `HH:MM`, for the product that has times (ADR 0052).
          if (options.times && cell.getUTCFullYear() < 1901) {
            const p = (n: number) => String(n).padStart(2, '0');
            return `${p(cell.getUTCHours())}:${p(cell.getUTCMinutes())}`;
          }
          // A date cell is a calendar day (`YYYY-MM-DD`), for the product that has dates (ADR 0053).
          if (options.dates) return cell.toISOString().slice(0, 10);
          return cell.toISOString();
        }
        return typeof cell === 'string' || typeof cell === 'number' ? cell : String(cell);
      }),
    );
    return { ok: true, matrix };
  } catch (e) {
    return { ok: false, code: isZipLimitError(e) ? 'zip_unsafe' : 'unreadable' };
  }
}

/** Writes a matrix of strings (every cell an explicit string cell) and starts the download. */
export async function downloadMatrix(
  matrix: readonly (readonly string[])[],
  fileName: string,
): Promise<void> {
  const { buildXlsxBlob, downloadBlob } = await import('../schedule/excel/writeSheet.js');
  downloadBlob(await buildXlsxBlob(matrix), fileName);
}
