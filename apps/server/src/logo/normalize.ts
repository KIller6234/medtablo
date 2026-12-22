// Logo normalisation (ADR 0020). Order: (1) structural validation and sanitising by magic bytes without
// decoding (image.ts: size, declared dimensions, animation, metadata and trailing bytes removed),
// (2) the surviving picture is DECODED and RE-ENCODED with sharp/libvips: orientation applied, colour
// converted to sRGB, scaled down to LOGO_LIMITS.maxSide (never enlarged), stored as WebP or PNG (the
// smaller one). Whatever the file contained besides pixels (script after the image, metadata) does not
// survive a re-encode.
import { LOGO_LIMITS, type LogoMime } from '@medtablo/shared';
import sharp, { type Sharp } from 'sharp';
import { PublicAppError } from '../http-errors.js';
import { inspectLogo, type LogoRefusal, type LogoResult } from './image.js';

/**
 * sharp/libvips settings are PROCESS-WIDE (shared by every caller in this Node process, not per
 * call): no operation cache, one libvips thread per operation, and only PNG, JPEG and WebP buffer
 * loaders may run (every other libvips loader, e.g. SVG, TIFF, GIF, PDF, is blocked).
 */
export function initImageLibrary(): void {
  sharp.cache(false);
  sharp.concurrency(1);
  sharp.block({ operation: ['VipsForeignLoad'] });
  sharp.unblock({
    operation: [
      'VipsForeignLoadPngBuffer',
      'VipsForeignLoadJpegBuffer',
      'VipsForeignLoadWebpBuffer',
    ],
  });
}
initImageLibrary();

/** At most `limit` jobs run at once, `maxQueue` wait; anything beyond is refused at once. */
export class Gate {
  private running = 0;
  private readonly waiting: (() => void)[] = [];
  constructor(
    private readonly limit: number,
    private readonly maxQueue: number,
  ) {}

  async run<T>(job: () => Promise<T>): Promise<T> {
    if (this.running >= this.limit) {
      if (this.waiting.length >= this.maxQueue) {
        throw new PublicAppError(
          503,
          'logo_busy',
          'Сервер зайнятий обробкою зображень, спробуйте за кілька секунд',
          { retryAfterSec: 2 },
        );
      }
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    } else {
      this.running++;
    }
    try {
      return await job();
    } finally {
      const next = this.waiting.shift();
      if (next)
        next(); // the slot passes to the next waiter
      else this.running--;
    }
  }
}

/** Shared by the cabinet and the platform routes: decoding is CPU and memory heavy. */
export const logoGate = new Gate(2, 6);

export interface LogoLogger {
  error(obj: object, msg: string): void;
}

const refuse = (reason: LogoRefusal): LogoResult => ({ ok: false, reason });

/** A damaged or unsupported picture is the client's fault; a timeout or memory failure is ours. */
export function isProcessingFailure(err: unknown): boolean {
  const text = err instanceof Error ? err.message : String(err);
  return /time(d)?[ -]?out|memory|alloc|abort|killed|too many open|EMFILE|ENOMEM/i.test(text);
}

// Lossy WebP quality ladder: a noisy picture that does not fit the stored size at 90 is retried lower.
const WEBP_QUALITIES = [90, 75, 55, 35] as const;

interface Encoded {
  mime: LogoMime;
  data: Buffer;
  width: number;
  height: number;
}

async function encode(pipeline: Sharp, mime: LogoMime, maxBytes: number): Promise<Encoded> {
  const done = async (p: Sharp): Promise<Encoded> => {
    const { data, info } = await p.toBuffer({ resolveWithObject: true });
    return { mime, data, width: info.width, height: info.height };
  };
  if (mime === 'image/png') {
    return done(pipeline.clone().png({ compressionLevel: 9, adaptiveFiltering: true, effort: 7 }));
  }
  let out = await done(pipeline.clone().webp({ quality: WEBP_QUALITIES[0], alphaQuality: 100 }));
  for (const quality of WEBP_QUALITIES.slice(1)) {
    if (out.data.length <= maxBytes) break;
    out = await done(pipeline.clone().webp({ quality, alphaQuality: 100, effort: 4 }));
  }
  return out;
}

export interface NormalizeOptions {
  log?: LogoLogger | undefined;
  maxStoredBytes?: number;
  /** Longer side of the stored picture; default `LOGO_LIMITS.maxSide`. */
  maxSide?: number;
  /** Only WebP is tried (photos: PNG is much bigger); default both, the smaller wins. */
  webpOnly?: boolean;
}

export async function normalizeLogo(
  input: Buffer,
  opts: NormalizeOptions = {},
): Promise<LogoResult> {
  const checked = inspectLogo(input);
  if (!checked.ok) return checked;
  const maxBytes = opts.maxStoredBytes ?? LOGO_LIMITS.maxStoredBytes;
  return logoGate.run(async () => {
    try {
      const pipeline = sharp(checked.data, {
        limitInputPixels: LOGO_LIMITS.maxInputPixels,
        sequentialRead: true,
        failOn: 'error',
        animated: false,
      })
        .timeout({ seconds: 10 })
        .rotate() // apply EXIF orientation (the sanitiser kept only that tag), then it is gone
        .resize({
          width: opts.maxSide ?? LOGO_LIMITS.maxSide,
          height: opts.maxSide ?? LOGO_LIMITS.maxSide,
          fit: 'inside',
          withoutEnlargement: true,
        })
        .toColourspace('srgb');
      // WebP carries alpha too; PNG is only chosen when it is smaller (flat logos, sharp edges).
      const candidates = (
        await Promise.all([
          encode(pipeline, 'image/webp', maxBytes),
          ...(opts.webpOnly ? [] : [encode(pipeline, 'image/png', maxBytes)]),
        ])
      )
        .filter((c) => c.data.length <= maxBytes)
        .sort((a, b) => a.data.length - b.data.length);
      const best = candidates[0];
      if (!best) return refuse('too_complex');
      return { ok: true, ...best };
    } catch (err) {
      if (!isProcessingFailure(err)) return refuse('corrupt');
      // Never the bytes of the file: only the error and the size.
      opts.log?.error({ err, inputBytes: input.length }, 'logo processing failed');
      throw new PublicAppError(
        500,
        'logo_processing_failed',
        'Не вдалося обробити зображення, спробуйте пізніше',
      );
    }
  });
}
