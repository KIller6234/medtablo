/**
 * Reads only the central directory of a zip (names, declared sizes, flags) and refuses archives that
 * could blow up the tab when inflated. Generalised from the Excel import guard (ADR 0004, ADR 0011
 * decision 3): the limits are passed in, so features never import each other.
 *
 * It reads the directory EXACTLY as fflate does (entry count at EOCD+8) and refuses everything
 * fflate could read differently: the two entry counts must agree, no zip64, no multi-disk, the
 * directory must end exactly at the EOCD record, and entry names must be unique. Runs before
 * anything is inflated; the same limits are enforced again per inflated entry (`fflate-sync.ts`).
 */
export interface ZipLimits {
  /** Entries in the archive (directories included). */
  entries: number;
  /** One entry, declared uncompressed bytes. */
  entryBytes: number;
  /** All entries together, declared uncompressed bytes. */
  totalBytes: number;
  /** Entries above `ratioFromBytes` may not inflate more than `ratio` times their packed size. */
  ratio: number;
  ratioFromBytes: number;
}

export type ZipRefusal =
  | 'not_zip'
  | 'zip_unsafe'
  | 'too_many_entries'
  | 'entry_too_big'
  | 'total_too_big'
  | 'ratio'
  | 'duplicate_entry'
  | 'encrypted'
  | 'symlink';

export interface ZipEntryInfo {
  name: string;
  /** 0 = stored, 8 = deflate (others are refused when reading). */
  method: number;
  /** Offset of the entry's local header. */
  localOffset: number;
  /** Declared uncompressed size. */
  size: number;
  packed: number;
  isDirectory: boolean;
}

export type ZipInspection =
  { ok: true; entries: ZipEntryInfo[] } | { ok: false; reason: ZipRefusal };

const SIG_EOCD = 0x06054b50;
const SIG_ZIP64_LOCATOR = 0x07064b50;
const SIG_CEN = 0x02014b50;
const EOCD_SIZE = 22;
const MAX_COMMENT = 0xffff;
const MAX_U32 = 0xffffffff;
const UNIX = 3;
const S_IFMT = 0xf000;
const S_IFLNK = 0xa000;

/** Finds the end-of-central-directory record the way fflate does: scanning back from the end. */
function findEocd(dv: DataView, length: number): number {
  for (let i = length - EOCD_SIZE; i >= Math.max(0, length - EOCD_SIZE - MAX_COMMENT); i--) {
    if (dv.getUint32(i, true) === SIG_EOCD) return i;
  }
  return -1;
}

const fail = (reason: ZipRefusal): ZipInspection => ({ ok: false, reason });

/**
 * Names are decoded exactly as fflate 0.8.3 does it: UTF-8 when general-purpose flag bit 11 is set,
 * Latin-1 otherwise, so the guard and any reader that relies on fflate see the same names. Invalid
 * UTF-8 in a bit-11 name is refused.
 */
export function inspectZip(bytes: Uint8Array, limits: ZipLimits): ZipInspection {
  if (
    bytes.length < EOCD_SIZE ||
    bytes[0] !== 0x50 ||
    bytes[1] !== 0x4b ||
    bytes[2] !== 0x03 ||
    bytes[3] !== 0x04
  ) {
    return fail('not_zip');
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocd = findEocd(dv, bytes.length);
  if (eocd < 0) return fail('not_zip');
  if (eocd >= 20 && dv.getUint32(eocd - 20, true) === SIG_ZIP64_LOCATOR) return fail('zip_unsafe');
  const disk = dv.getUint16(eocd + 4, true);
  const cdDisk = dv.getUint16(eocd + 6, true);
  const entriesOnDisk = dv.getUint16(eocd + 8, true);
  const count = dv.getUint16(eocd + 10, true);
  const cdSize = dv.getUint32(eocd + 12, true);
  const cdOffset = dv.getUint32(eocd + 16, true);
  if (disk !== 0 || cdDisk !== 0 || entriesOnDisk !== count) return fail('zip_unsafe');
  if (count === 0xffff || cdSize === MAX_U32 || cdOffset === MAX_U32) return fail('zip_unsafe');
  if (count > limits.entries) return fail('too_many_entries');
  if (cdOffset + cdSize !== eocd) return fail('zip_unsafe');

  const utf8 = new TextDecoder('utf-8', { fatal: true });
  const entries: ZipEntryInfo[] = [];
  const names = new Set<string>();
  let pos = cdOffset;
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (pos + 46 > eocd || dv.getUint32(pos, true) !== SIG_CEN) return fail('not_zip');
    const madeBy = dv.getUint16(pos + 4, true);
    const flags = dv.getUint16(pos + 8, true);
    const method = dv.getUint16(pos + 10, true);
    const packed = dv.getUint32(pos + 20, true);
    const size = dv.getUint32(pos + 24, true);
    const nameLen = dv.getUint16(pos + 28, true);
    const extraLen = dv.getUint16(pos + 30, true);
    const commentLen = dv.getUint16(pos + 32, true);
    const external = dv.getUint32(pos + 38, true);
    const localOffset = dv.getUint32(pos + 42, true);
    if (pos + 46 + nameLen + extraLen + commentLen > eocd) return fail('not_zip');
    if (packed === MAX_U32 || size === MAX_U32) return fail('zip_unsafe');
    if ((flags & 1) !== 0) return fail('encrypted');
    if (madeBy >>> 8 === UNIX && ((external >>> 16) & S_IFMT) === S_IFLNK) return fail('symlink');
    total += size;
    if (size > limits.entryBytes) return fail('entry_too_big');
    if (total > limits.totalBytes) return fail('total_too_big');
    if (size > limits.ratioFromBytes && size > packed * limits.ratio) return fail('ratio');
    // A real deflate stream is never much bigger than the data (stored blocks cost 5 bytes per
    // 64 KiB). A header that declares little over a big stream is lying: whatever reads it would
    // decode the whole stream anyway.
    if (packed > size + (size >> 2) + 64) return fail('ratio');
    const nameBytes = bytes.subarray(pos + 46, pos + 46 + nameLen);
    let name: string;
    if ((flags & 2048) !== 0) {
      try {
        name = utf8.decode(nameBytes);
      } catch {
        return fail('zip_unsafe');
      }
    } else {
      name = '';
      for (const b of nameBytes) name += String.fromCharCode(b);
    }
    // `{}[name] = ...` with this name would swap the prototype of a result object.
    if (name === '__proto__') return fail('zip_unsafe');
    if (names.has(name)) return fail('duplicate_entry');
    names.add(name);
    entries.push({ name, method, localOffset, size, packed, isDirectory: name.endsWith('/') });
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return { ok: true, entries };
}
