// Zip of a language folder, built and read in the browser (ADR 0011 decision 3). Heavy: it pulls
// fflate in, so it is imported dynamically (on click) and never from the player.
import { LOCALE_FOLDER_LIMITS, type FolderIssue } from '@medtablo/shared';
import { readZipEntries, writeZipText } from '../../lib/zip/archive.js';
import type { ZipLimits, ZipRefusal } from '../../lib/zip/guard.js';

export const LOCALE_ZIP_LIMITS: ZipLimits = {
  entries: LOCALE_FOLDER_LIMITS.files,
  entryBytes: LOCALE_FOLDER_LIMITS.fileBytes,
  totalBytes: LOCALE_FOLDER_LIMITS.totalBytes,
  ratio: LOCALE_FOLDER_LIMITS.ratio,
  ratioFromBytes: LOCALE_FOLDER_LIMITS.ratioFromBytes,
};

/** Base names the folder format reads (board.json, system.json, alert.json, language.json). */
const KNOWN_FILE = /^(?:board|system|alert|language)\.json$/;

/** The archive itself: all entries at most 256 KiB, so even incompressible data fits in 512 KiB. */
export const MAX_ZIP_FILE_BYTES = 512 * 1024;

export type ZipProblem = ZipRefusal | 'unreadable' | 'file_too_big';

export type LocaleZipResult =
  | {
      ok: true;
      /** `path -> JSON text`, ready for the shared folder parser and the server. */
      files: Record<string, string>;
      /** Entries that are not UTF-8: reported as `not_json` before anything is sent. */
      problems: FolderIssue[];
    }
  | { ok: false; reason: ZipProblem };

/** `Blob.arrayBuffer` with a FileReader fallback (older engines, jsdom). */
function readBytes(file: Blob): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === 'function') {
    return file.arrayBuffer().then((b) => new Uint8Array(b));
  }
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(new Uint8Array(r.result as ArrayBuffer));
    r.onerror = () => reject(r.error ?? new Error('read failed'));
    r.readAsArrayBuffer(file);
  });
}

/** Names echoed in problems: letters, digits and `._-/` only (the shared parser applies the same cut). */
const safeName = (n: string) => n.slice(0, 100).replace(/[^\p{L}\p{N}._\-/ ]/gu, '?') || '?';

export async function readLocaleZip(file: Blob): Promise<LocaleZipResult> {
  if (file.size > MAX_ZIP_FILE_BYTES) return { ok: false, reason: 'file_too_big' };
  let bytes: Uint8Array;
  try {
    bytes = await readBytes(file);
  } catch {
    return { ok: false, reason: 'unreadable' };
  }
  const zip = readZipEntries(bytes, LOCALE_ZIP_LIMITS);
  if (!zip.ok) return { ok: false, reason: zip.reason };
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const files: Record<string, string> = {};
  const problems: FolderIssue[] = [];
  for (const [name, data] of Object.entries(zip.entries)) {
    // Only files the folder format knows are decoded. Everything else (`.DS_Store`, AppleDouble
    // `__MACOSX/._*`, a README) may be binary: it goes on as empty text and the shared parser lists
    // it as ignored, never as an error.
    if (!KNOWN_FILE.test(name.slice(name.lastIndexOf('/') + 1))) {
      files[name] = '';
      continue;
    }
    try {
      files[name] = decoder.decode(data);
    } catch {
      files[name] = '';
      problems.push({ file: safeName(name), reason: 'not_json' });
    }
  }
  return { ok: true, files, problems };
}

/** The bytes of `<code>.zip` for the export map `path -> text`. */
export const buildLocaleZip = (files: Record<string, string>): Uint8Array => writeZipText(files);

/** Saves bytes through a temporary link (Blob URL), the way the Excel export does. */
export function downloadBytes(fileName: string, bytes: Uint8Array): void {
  const blob = new Blob([bytes as BlobPart], { type: 'application/zip' });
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
