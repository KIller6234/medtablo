import { IMPORT_LIMITS } from '@medtablo/shared';

export type ZipVerdict = 'ok' | 'not_xlsx' | 'zip_unsafe';

const SIG_EOCD = 0x06054b50;
const SIG_ZIP64_LOCATOR = 0x07064b50;
const SIG_CEN = 0x02014b50;
const EOCD_SIZE = 22;
const MAX_COMMENT = 0xffff;
const MAX_U32 = 0xffffffff;

/** Finds the end-of-central-directory record the way fflate does: scanning back from the end. */
function findEocd(dv: DataView, length: number): number {
  for (let i = length - EOCD_SIZE; i >= Math.max(0, length - EOCD_SIZE - MAX_COMMENT); i--) {
    if (dv.getUint32(i, true) === SIG_EOCD) return i;
  }
  return -1;
}

/**
 * Reads only the zip central directory (names and declared sizes) and refuses archives that could
 * blow up the tab when inflated. It reads the directory EXACTLY as fflate does (entry count at
 * EOCD+8) and refuses everything fflate could read differently: the two entry counts must agree,
 * no zip64, no multi-disk, and the directory must end exactly at the EOCD record. Limits: entry
 * count, total / per-entry declared size, per-entry compression ratio. Runs before the Excel
 * library inflates anything; the same limits are enforced again per inflated entry by the
 * fflate-sync alias. The server re-validates all data, so this protects the user's own tab.
 */
export function guardZip(bytes: Uint8Array): ZipVerdict {
  if (
    bytes.length < EOCD_SIZE ||
    bytes[0] !== 0x50 ||
    bytes[1] !== 0x4b ||
    bytes[2] !== 0x03 ||
    bytes[3] !== 0x04
  ) {
    return 'not_xlsx';
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocd = findEocd(dv, bytes.length);
  if (eocd < 0) return 'not_xlsx';
  if (eocd >= 20 && dv.getUint32(eocd - 20, true) === SIG_ZIP64_LOCATOR) return 'zip_unsafe';
  const disk = dv.getUint16(eocd + 4, true);
  const cdDisk = dv.getUint16(eocd + 6, true);
  const entriesOnDisk = dv.getUint16(eocd + 8, true);
  const entries = dv.getUint16(eocd + 10, true);
  const cdSize = dv.getUint32(eocd + 12, true);
  const cdOffset = dv.getUint32(eocd + 16, true);
  if (disk !== 0 || cdDisk !== 0 || entriesOnDisk !== entries) return 'zip_unsafe';
  if (entries === 0xffff || cdSize === MAX_U32 || cdOffset === MAX_U32) return 'zip_unsafe';
  if (entries > IMPORT_LIMITS.zipEntries) return 'zip_unsafe';
  if (cdOffset + cdSize !== eocd) return 'zip_unsafe';

  const decoder = new TextDecoder();
  let pos = cdOffset;
  let total = 0;
  let hasWorkbook = false;
  for (let n = 0; n < entries; n++) {
    if (pos + 46 > eocd || dv.getUint32(pos, true) !== SIG_CEN) return 'not_xlsx';
    const packed = dv.getUint32(pos + 20, true);
    const size = dv.getUint32(pos + 24, true);
    const nameLen = dv.getUint16(pos + 28, true);
    const extraLen = dv.getUint16(pos + 30, true);
    const commentLen = dv.getUint16(pos + 32, true);
    if (pos + 46 + nameLen + extraLen + commentLen > eocd) return 'not_xlsx';
    if (packed === MAX_U32 || size === MAX_U32) return 'zip_unsafe';
    total += size;
    if (size > IMPORT_LIMITS.zipEntryBytes || total > IMPORT_LIMITS.zipUncompressedBytes) {
      return 'zip_unsafe';
    }
    if (size > IMPORT_LIMITS.zipRatioFromBytes && size > packed * IMPORT_LIMITS.zipRatio) {
      return 'zip_unsafe';
    }
    if (decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen)) === 'xl/workbook.xml') {
      hasWorkbook = true;
    }
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return hasWorkbook ? 'ok' : 'not_xlsx';
}
