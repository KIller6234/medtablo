// Drop-in replacement for `fflate`, wired in as an alias in vite.config.ts and vitest.config.ts
// (ADR 0004 §1). Why it exists:
//  1. `fflate`'s async `unzip` / `zip` start a Web Worker from a `blob:` URL for big inputs (an entry
//     of 512 KiB+ unpacked, 160 KB+ packed). Our production CSP (`default-src 'self'`, no
//     `worker-src`) blocks that, so large files would fail in production only. These versions run
//     on the main thread (`unzipSync` / `zipSync`) and keep the callback signature the Excel
//     libraries expect. The inputs are small and capped, so blocking is a few milliseconds.
//  2. `unzipSync` allocates a buffer of the size an entry DECLARES before inflating it. The filter
//     below refuses oversized, over-compressed and too many entries before that allocation.
// Everything else is re-exported unchanged.
import { unzipSync, zipSync } from 'fflate/browser';
import type {
  AsyncUnzipOptions,
  AsyncZipOptions,
  AsyncZippable,
  FlateCallback,
  FlateError,
  UnzipCallback,
  UnzipFileInfo,
} from 'fflate/browser';
import { IMPORT_LIMITS } from '@medtablo/shared';
import type { ZipLimits } from './guard.js';

export * from 'fflate/browser';

/** An archive entry broke the limits of the import (size, compression ratio, count). */
export class ZipLimitError extends Error {
  readonly reason: 'entry_too_big' | 'total_too_big' | 'ratio' | 'too_many_entries';
  constructor(reason: ZipLimitError['reason']) {
    super(`zip limit: ${reason}`);
    this.name = 'ZipLimitError';
    this.reason = reason;
  }
}

/** Throws when an entry that is going to be inflated would break a limit. Stateful per archive. */
export function createEntryLimiter(limits: ZipLimits) {
  let entries = 0;
  let total = 0;
  return (f: Pick<UnzipFileInfo, 'size' | 'originalSize'>): void => {
    if (++entries > limits.entries) throw new ZipLimitError('too_many_entries');
    if (f.originalSize > limits.entryBytes) throw new ZipLimitError('entry_too_big');
    total += f.originalSize;
    if (total > limits.totalBytes) throw new ZipLimitError('total_too_big');
    if (f.originalSize > limits.ratioFromBytes && f.originalSize > f.size * limits.ratio) {
      throw new ZipLimitError('ratio');
    }
  };
}

type Result<T> = { ok: true; value: T } | { ok: false; error: unknown };
const attempt = <T>(fn: () => T): Result<T> => {
  try {
    return { ok: true, value: fn() };
  } catch (error) {
    return { ok: false, error };
  }
};

/**
 * Limits of the callback `unzip` this module provides to the Excel libraries (it is their `fflate`
 * alias, so it is only ever called by them). They are bound HERE, from the shared constants, at
 * call time: nothing is registered from elsewhere, so no import order, module duplication (the Vite
 * dev optimizer pre-bundles this file as its own copy) or cache state can leave it without limits.
 */
const EXCEL_UNZIP_LIMITS: ZipLimits = {
  entries: IMPORT_LIMITS.zipEntries,
  entryBytes: IMPORT_LIMITS.zipEntryBytes,
  totalBytes: IMPORT_LIMITS.zipUncompressedBytes,
  ratio: IMPORT_LIMITS.zipRatio,
  ratioFromBytes: IMPORT_LIMITS.zipRatioFromBytes,
};

/** Same signature as fflate's callback `unzip`, but synchronous inside and limit-checked. */
export function unzip(
  data: Uint8Array,
  opts: AsyncUnzipOptions | UnzipCallback,
  cb?: UnzipCallback,
): () => void {
  const callback = typeof opts === 'function' ? opts : cb!;
  const userFilter = typeof opts === 'function' ? undefined : opts.filter;
  const limit = createEntryLimiter(EXCEL_UNZIP_LIMITS);
  const r = attempt(() =>
    unzipSync(data, {
      filter: (f) => {
        if (userFilter && !userFilter(f)) return false;
        limit(f);
        return true;
      },
    }),
  );
  if (r.ok) callback(null, r.value);
  else callback(r.error as FlateError, null as never);
  return () => undefined;
}

/** Same signature as fflate's callback `zip`, but synchronous inside (no Worker). */
export function zip(
  data: AsyncZippable,
  opts: AsyncZipOptions | FlateCallback,
  cb?: FlateCallback,
): () => void {
  const callback = typeof opts === 'function' ? opts : cb!;
  const r = attempt(() => zipSync(data as never, typeof opts === 'function' ? {} : opts));
  if (r.ok) callback(null, r.value);
  else callback(r.error as FlateError, null as never);
  return () => undefined;
}
