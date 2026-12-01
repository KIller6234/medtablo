// Adapter around `write-excel-file` (ADR 0004): every cell is an explicit string, never a formula.
import writeExcelFile from 'write-excel-file/universal';

export const SHEET_NAME = 'Розклад';
const WIDTHS = [26, 32, 9, 8, 13, 13, 13, 13, 13, 34];

/** "medtablo-schedule-YYYY-MM-DD.xlsx" in the browser's local date; no organization or personal data. */
export function exportFileName(date: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `medtablo-schedule-${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}.xlsx`;
}

export async function buildXlsxBlob(matrix: readonly (readonly string[])[]): Promise<Blob> {
  const data = matrix.map((row, r) =>
    row.map((value) =>
      value === ''
        ? null
        : { value, type: String, ...(r === 0 ? { fontWeight: 'bold' as const } : {}) },
    ),
  );
  return writeExcelFile(data, {
    sheet: SHEET_NAME,
    columns: WIDTHS.map((width) => ({ width })),
  }).toBlob();
}

/** Starts a browser download of the blob. */
export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
