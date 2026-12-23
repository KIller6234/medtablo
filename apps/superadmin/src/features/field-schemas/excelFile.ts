// Writes the Excel template in the browser (ADR 0004, 0049): the server sends the cells, this turns them
// into an .xlsx. Every cell is an explicit string, never a formula. The library is loaded on the first
// click only (its own chunk).
import { t } from '../../i18n/uk.js';

type Matrix = readonly (readonly string[])[];

const cells = (m: Matrix, bold: boolean, wrap = false) =>
  m.map((row, r) =>
    row.map((value) =>
      value === ''
        ? null
        : {
            value,
            type: String,
            ...(bold && r === 0 ? { fontWeight: 'bold' as const } : {}),
            ...(wrap ? { wrap: true } : {}),
          },
    ),
  );
const widths = (m: Matrix) =>
  Array.from({ length: Math.max(1, ...m.map((r) => r.length)) }, (_v, c) => ({
    width: Math.min(48, Math.max(12, ...m.map((r) => (r[c] ?? '').length + 2))),
  }));

export async function buildTemplateBlob(data: Matrix, hints: Matrix): Promise<Blob> {
  const { default: writeExcelFile } = await import('write-excel-file/universal');
  return writeExcelFile([
    {
      data: cells(data, true),
      sheet: t('fieldSchemas.excel.dataSheet'),
      columns: widths(data),
      stickyRowsCount: 1,
    },
    {
      data: cells(hints, true, true),
      sheet: t('fieldSchemas.excel.hintsSheet'),
      columns: widths(hints),
      stickyRowsCount: 1,
    },
  ]).toBlob();
}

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
