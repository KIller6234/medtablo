// Synchronous zip read/write (no Web Worker, so the production CSP is not a problem: ADR 0004 §1,
// ADR 0011 decision 3). Heavy code: import it only from lazily loaded chunks, never from the player.
import { Inflate, strToU8, zipSync } from 'fflate';
import { inspectZip, type ZipLimits, type ZipRefusal } from './guard.js';

export type ZipReadResult =
  | { ok: true; entries: Record<string, Uint8Array> }
  | { ok: false; reason: ZipRefusal | 'unreadable' };

const SIG_LOCAL = 0x04034b50;
/** Input is fed to the inflater in slices this big, so the output is checked every few KB of input. */
export const INFLATE_SLICE = 1024;

/**
 * Inflates `data` and gives up as soon as the output would be longer than `size`. fflate's one-shot
 * `inflateSync` decodes the whole stream even when the header declared less (200 KB of deflate can
 * stand for 200 MiB); here a slice of 1 KB can add at most about 1 MB before the check stops it.
 * Returns null when the stream is not exactly `size` bytes (longer, shorter or damaged).
 */
export function inflateExactly(
  data: Uint8Array,
  size: number,
  /** Test seam: called with the number of input bytes fed so far. */
  onFeed?: (fed: number) => void,
): Uint8Array | null {
  const chunks: Uint8Array[] = [];
  let length = 0;
  let over = false;
  try {
    const inflater = new Inflate((chunk) => {
      length += chunk.length;
      if (length > size) over = true;
      else chunks.push(chunk);
    });
    for (let i = 0; i < data.length && !over; i += INFLATE_SLICE) {
      inflater.push(data.subarray(i, i + INFLATE_SLICE), i + INFLATE_SLICE >= data.length);
      onFeed?.(Math.min(i + INFLATE_SLICE, data.length));
    }
  } catch {
    return null;
  }
  if (over || length !== size) return null;
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

/**
 * Reads the file entries of a zip after the guard agreed to the whole directory. Every entry is
 * extracted by its own bounded inflate (see above): a header that lies about its size has ONE
 * outcome, `unreadable`. Directory entries are skipped. The result has no prototype, so no entry
 * name can reach `Object.prototype`.
 */
export function readZipEntries(bytes: Uint8Array, limits: ZipLimits): ZipReadResult {
  const seen = inspectZip(bytes, limits);
  if (!seen.ok) return seen;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entries: Record<string, Uint8Array> = Object.create(null) as Record<string, Uint8Array>;
  for (const e of seen.entries) {
    if (e.isDirectory) continue;
    const at = e.localOffset;
    if (at + 30 > bytes.length || dv.getUint32(at, true) !== SIG_LOCAL) {
      return { ok: false, reason: 'unreadable' };
    }
    const start = at + 30 + dv.getUint16(at + 26, true) + dv.getUint16(at + 28, true);
    const end = start + e.packed;
    if (end > bytes.length) return { ok: false, reason: 'unreadable' };
    const packed = bytes.subarray(start, end);
    let data: Uint8Array | null;
    if (e.method === 0) data = packed.length === e.size ? packed.slice() : null;
    else if (e.method === 8) data = inflateExactly(packed, e.size);
    else data = null;
    if (!data) return { ok: false, reason: 'unreadable' };
    entries[e.name] = data;
  }
  return { ok: true, entries };
}

/** A zip of text files (UTF-8), names as given. The output is the content of `<code>.zip`. */
export function writeZipText(files: Record<string, string>): Uint8Array {
  const input: Record<string, Uint8Array> = {};
  for (const [name, text] of Object.entries(files)) input[name] = strToU8(text);
  return zipSync(input, { level: 6 });
}
