// Storage of the APK files: a directory OUTSIDE the web root (APK_STORAGE_DIR). File names are
// generated here (`<id>.apk`); nothing from the client reaches a path.
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { AppError } from '../http-errors.js';

/**
 * Hard ceiling of one APK (the player is a WebView shell, a few MiB). 90 MiB stays under the
 * nginx upload limit set for the upload route (deploy/nginx-site.conf).
 */
export const APK_MAX_BYTES = 90 * 1024 * 1024;
/** All stored files together (revoked ones stay on disk) and their number. */
export const APK_QUOTA_BYTES = 1024 * 1024 * 1024;
export const APK_MAX_RELEASES = 50;
/** An upload with no byte for this long is cut. */
export const APK_IDLE_MS = 30_000;
/** The whole upload may take this long however steadily it flows. */
export const APK_TOTAL_MS = 10 * 60_000;
/** A leftover temp file older than this belongs to a dead upload. */
const STALE_PART_MS = 60 * 60_000;

export interface ApkFileStore {
  /** Streams `source` into a temp file; refuses beyond `maxBytes` or after `idleMs` of silence. */
  receive(
    source: Readable,
    maxBytes: number,
    idleMs?: number,
    totalMs?: number,
  ): Promise<ReceivedFile>;
  /** Moves a received file to its final `fileKey`. */
  commit(file: ReceivedFile, fileKey: string): Promise<void>;
  discard(file: ReceivedFile): Promise<void>;
  remove(fileKey: string): Promise<void>;
  open(fileKey: string, range?: { start: number; end: number }): Readable;
  size(fileKey: string): Promise<number | null>;
  /** Deletes temp files of dead uploads (older than `maxAgeMs`); returns how many. */
  sweep(maxAgeMs?: number): Promise<number>;
}

export interface ReceivedFile {
  path: string;
  sha256: string;
  sizeBytes: number;
}

const KEY_RE = /^[A-Za-z0-9_-]{1,64}\.apk$/;
const PART_RE = /^\.upload-[0-9a-f]+\.part$/;

export function createApkStore(dir: string): ApkFileStore {
  const root = resolve(dir);
  const pathOf = (fileKey: string): string => {
    if (!KEY_RE.test(fileKey)) throw new Error('invalid file key');
    const p = resolve(root, fileKey);
    if (!p.startsWith(root + sep)) throw new Error('invalid file key');
    return p;
  };

  async function sweep(maxAgeMs = STALE_PART_MS): Promise<number> {
    let names: string[];
    try {
      names = await readdir(root);
    } catch {
      return 0;
    }
    let removed = 0;
    for (const name of names) {
      if (!PART_RE.test(name)) continue;
      try {
        const info = await stat(join(root, name));
        if (Date.now() - info.mtimeMs >= maxAgeMs) {
          await rm(join(root, name), { force: true });
          removed += 1;
        }
      } catch {
        // gone in the meantime
      }
    }
    return removed;
  }

  return {
    sweep,
    async receive(source, maxBytes, idleMs = APK_IDLE_MS, totalMs = APK_TOTAL_MS) {
      await mkdir(root, { recursive: true, mode: 0o750 });
      await sweep();
      const path = join(root, `.upload-${randomBytes(12).toString('hex')}.part`);
      const hash = createHash('sha256');
      let sizeBytes = 0;
      const stop = new AbortController();
      let timer = setTimeout(() => stop.abort(), idleMs);
      const overall = setTimeout(() => stop.abort(), totalMs);
      const meter = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          sizeBytes += chunk.length;
          if (sizeBytes > maxBytes) return cb(new AppError(413, 'apk_too_large', 'Файл завеликий'));
          clearTimeout(timer);
          timer = setTimeout(() => stop.abort(), idleMs);
          hash.update(chunk);
          cb(null, chunk);
        },
      });
      try {
        await pipeline(source, meter, createWriteStream(path, { flags: 'wx', mode: 0o640 }), {
          signal: stop.signal,
        });
      } catch (err) {
        await rm(path, { force: true });
        if (err instanceof AppError) throw err;
        if (stop.signal.aborted) {
          throw new AppError(408, 'apk_upload_stalled', 'Завантаження зависло, спробуйте ще раз');
        }
        throw new AppError(400, 'apk_upload_aborted', 'Завантаження перервано');
      } finally {
        clearTimeout(timer);
        clearTimeout(overall);
      }
      return { path, sha256: hash.digest('hex'), sizeBytes };
    },
    async commit(file, fileKey) {
      await rename(file.path, pathOf(fileKey));
    },
    async discard(file) {
      await rm(file.path, { force: true });
    },
    async remove(fileKey) {
      await rm(pathOf(fileKey), { force: true });
    },
    open(fileKey, range) {
      return createReadStream(pathOf(fileKey), range);
    },
    async size(fileKey) {
      try {
        return (await stat(pathOf(fileKey))).size;
      } catch {
        return null;
      }
    },
  };
}
