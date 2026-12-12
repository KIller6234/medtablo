// A cheap structural check that an uploaded file is an APK: ZIP signature, a readable central
// directory and an `AndroidManifest.xml` entry whose local header is where the directory says.
// Only the manifest is read (stored or inflated with a hard output cap, so a zip bomb costs a few
// MiB at most) and entry names are only compared, never used as paths. The manifest must be a binary
// AXML with a package and a versionCode. The real signature check is Android's own at install time.
import { open } from 'node:fs/promises';
import { inflateRawSync } from 'node:zlib';
import { parseManifestIdentity } from './axml.js';

const EOCD_SIG = 0x06054b50;
const CEN_SIG = 0x02014b50;
const LOC_SIG = 0x04034b50;
const EOCD_MIN = 22;
const MAX_COMMENT = 0xffff;
/** A central directory above this is not an app we ship; refuse before reading it. */
const MAX_CENTRAL_BYTES = 4 * 1024 * 1024;
const MAX_ENTRIES = 100_000;
/** AndroidManifest.xml is a few KiB to a few hundred KiB; a claimed size beyond this is a lie. */
const MAX_MANIFEST_BYTES = 16 * 1024 * 1024;

export type ApkInspection =
  { ok: true; packageName: string; versionCode: number } | { ok: false; reason: string };

const bad = (reason: string): ApkInspection => ({ ok: false, reason });

export async function inspectApk(path: string): Promise<ApkInspection> {
  const fh = await open(path, 'r');
  try {
    const size = (await fh.stat()).size;
    if (size < EOCD_MIN + 4) return bad('too_small');
    const head = Buffer.alloc(4);
    await fh.read(head, 0, 4, 0);
    if (head.readUInt32LE(0) !== LOC_SIG) return bad('not_zip');

    const tailLen = Math.min(size, EOCD_MIN + MAX_COMMENT);
    const tail = Buffer.alloc(tailLen);
    await fh.read(tail, 0, tailLen, size - tailLen);
    let at = -1;
    for (let i = tailLen - EOCD_MIN; i >= 0; i -= 1) {
      if (tail.readUInt32LE(i) !== EOCD_SIG) continue;
      const commentLen = tail.readUInt16LE(i + 20);
      if (i + EOCD_MIN + commentLen === tailLen) {
        at = i;
        break;
      }
    }
    if (at < 0) return bad('no_central_directory');

    const entries = tail.readUInt16LE(at + 10);
    const cdSize = tail.readUInt32LE(at + 12);
    const cdOffset = tail.readUInt32LE(at + 16);
    if (entries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      return bad('zip64_unsupported');
    }
    const eocdPos = size - tailLen + at;
    if (entries === 0 || entries > MAX_ENTRIES) return bad('bad_entry_count');
    if (cdSize === 0 || cdSize > MAX_CENTRAL_BYTES) return bad('bad_central_directory');
    if (cdOffset + cdSize > eocdPos) return bad('bad_central_directory');

    const cd = Buffer.alloc(cdSize);
    await fh.read(cd, 0, cdSize, cdOffset);
    let p = 0;
    // Two entries with this name are ambiguous (which one does Android read?): refused.
    let found: {
      method: number;
      compressed: number;
      uncompressed: number;
      localOffset: number;
    } | null = null;
    for (let n = 0; n < entries; n += 1) {
      if (p + 46 > cdSize || cd.readUInt32LE(p) !== CEN_SIG) return bad('bad_central_directory');
      const method = cd.readUInt16LE(p + 10);
      const compressed = cd.readUInt32LE(p + 20);
      const uncompressed = cd.readUInt32LE(p + 24);
      const nameLen = cd.readUInt16LE(p + 28);
      const extraLen = cd.readUInt16LE(p + 30);
      const commentLen = cd.readUInt16LE(p + 32);
      const localOffset = cd.readUInt32LE(p + 42);
      const end = p + 46 + nameLen + extraLen + commentLen;
      if (end > cdSize) return bad('bad_central_directory');
      if (cd.toString('latin1', p + 46, p + 46 + nameLen) === 'AndroidManifest.xml') {
        if (found) return bad('duplicate_manifest');
        found = { method, compressed, uncompressed, localOffset };
      }
      p = end;
    }
    if (!found) return bad('no_manifest');
    const { method, compressed, uncompressed, localOffset } = found;
    if (uncompressed === 0 || uncompressed > MAX_MANIFEST_BYTES) return bad('bad_manifest');
    if (localOffset + 30 > cdOffset) return bad('bad_manifest');
    if (compressed === 0 || compressed > MAX_MANIFEST_BYTES) return bad('bad_manifest');
    if (method !== 0 && method !== 8) return bad('bad_manifest');
    const local = Buffer.alloc(30);
    await fh.read(local, 0, 30, localOffset);
    if (local.readUInt32LE(0) !== LOC_SIG) return bad('bad_manifest');
    const localNameLen = local.readUInt16LE(26);
    const dataAt = localOffset + 30 + localNameLen + local.readUInt16LE(28);
    if (dataAt + compressed > cdOffset) return bad('bad_manifest');
    // The local header must name the same entry as the central directory says.
    const localName = Buffer.alloc(localNameLen);
    await fh.read(localName, 0, localNameLen, localOffset + 30);
    if (localName.toString('latin1') !== 'AndroidManifest.xml') return bad('bad_manifest');
    const stored = Buffer.alloc(compressed);
    await fh.read(stored, 0, compressed, dataAt);
    let manifest: Buffer;
    try {
      manifest =
        method === 0 ? stored : inflateRawSync(stored, { maxOutputLength: MAX_MANIFEST_BYTES });
    } catch {
      return bad('bad_manifest');
    }
    if (manifest.length !== uncompressed) return bad('bad_manifest');
    const identity = parseManifestIdentity(manifest);
    return identity ? { ok: true, ...identity } : bad('bad_manifest');
  } finally {
    await fh.close();
  }
}
