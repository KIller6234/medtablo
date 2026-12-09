import { z } from 'zod';

/**
 * Organization logo (task A.1, ADR 0016, ADR 0020 normalisation). The limits are shared so the admin form can refuse a
 * bad file before it is sent; the server re-checks everything on the bytes themselves.
 */
export const LOGO_LIMITS = {
  /** The uploaded file (input), 1 MiB. */
  maxBytes: 1024 * 1024,
  /** The stored picture is scaled down so its longer side is at most this many pixels (never enlarged). */
  maxSide: 512,
  /** Header-declared size of the INPUT, checked before anything is decoded (decompression-bomb guard). */
  maxInputSide: 8192,
  maxInputPixels: 4096 * 4096,
  /** What the server stores (and the board caches) never exceeds this. */
  maxStoredBytes: 512 * 1024,
} as const;

/** SVG is deliberately absent: a vector image can carry script (stored XSS). */
export const LOGO_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export type LogoMime = (typeof LOGO_MIME_TYPES)[number];

/**
 * Where a logo is served: `<sha256 of the stored bytes>-<random 128-bit token of this upload>`.
 * The hash lets the service worker verify what it caches; the token makes the address unguessable
 * (a hash alone could be recomputed by anyone who holds the same public picture). A new upload has a
 * new token, so the address never goes stale. The address is the access key of a public image.
 */
export const LOGO_URL_PREFIX = '/api/player/logo/';
export const LOGO_HASH_RE = /^[0-9a-f]{64}$/;
export const LOGO_TOKEN_RE = /^[0-9a-f]{32}$/;
export const LOGO_ADDRESS_RE = /^[0-9a-f]{64}-[0-9a-f]{32}$/;
export const logoUrlOf = (sha256: string, token: string): string =>
  `${LOGO_URL_PREFIX}${sha256}-${token}`;

export const logoUrlSchema = z
  .string()
  .max(LOGO_URL_PREFIX.length + 97)
  .refine(
    (v) => v.startsWith(LOGO_URL_PREFIX) && LOGO_ADDRESS_RE.test(v.slice(LOGO_URL_PREFIX.length)),
  );

/** What the admin sees about the stored logo (never the bytes). */
export const logoInfoSchema = z.object({
  logo: z
    .object({
      url: logoUrlSchema,
      mime: z.enum(LOGO_MIME_TYPES),
      width: z.number().int().positive(),
      height: z.number().int().positive(),
      bytes: z.number().int().positive(),
      updatedAt: z.string(),
    })
    .nullable(),
});
export type LogoInfo = z.infer<typeof logoInfoSchema>;
