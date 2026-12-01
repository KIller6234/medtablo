import { useState } from 'react';
import { buildExportMatrix, toTsv } from '@medtablo/shared';
import { listDoctors } from '../../api/doctors.js';
import { listFloors } from '../../api/floors.js';
import { ApiError } from '../../api/errors.js';
import { t, tf } from '../../i18n/uk.js';

/** Everything the user can see in the table (no filter), as a matrix in the import layout. */
async function loadMatrix() {
  const [doctors, floors] = await Promise.all([listDoctors({}), listFloors()]);
  return { doctors, matrix: buildExportMatrix(doctors, floors) };
}

/**
 * "Експорт в Excel" and "Копіювати для Excel". Both read fresh data from the API (never the
 * filtered table). The Excel library is loaded only when the user presses the export button.
 */
export function useExcelTransfer(announce: (text: string) => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(job: () => Promise<void>, failed: string) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await job();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : failed);
    } finally {
      setBusy(false);
    }
  }

  const exportXlsx = () =>
    run(async () => {
      announce(t('schedule.excel.exporting'));
      const { doctors, matrix } = await loadMatrix();
      if (doctors.length === 0) {
        announce('');
        setError(t('schedule.excel.exportEmpty'));
        return;
      }
      const { buildXlsxBlob, downloadBlob, exportFileName } = await import('./excel/writeSheet.js');
      const name = exportFileName(new Date());
      downloadBlob(await buildXlsxBlob(matrix), name);
      announce(tf('schedule.excel.exported', { name }));
    }, t('schedule.excel.exportFailed'));

  const copyTsv = () =>
    run(async () => {
      const { doctors, matrix } = await loadMatrix();
      if (doctors.length === 0) {
        setError(t('schedule.excel.exportEmpty'));
        return;
      }
      try {
        await navigator.clipboard.writeText(toTsv(matrix));
      } catch {
        setError(t('schedule.excel.copyFailed'));
        return;
      }
      announce(tf('schedule.excel.copied', { n: doctors.length }));
    }, t('schedule.excel.copyFailed'));

  return { busy, error, exportXlsx, copyTsv };
}
