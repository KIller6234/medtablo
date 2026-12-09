# ADR 0020. Logo normalisation: decode and re-encode with sharp

Status: accepted (2026-12-09). Amends ADR 0016 (which kept "no image library, sanitise without decoding").

## Decision of the owner

A logo is accepted up to 1 MiB (PNG, JPEG, WebP; SVG stays forbidden). The server normalises it: the picture is scaled down
so its longer side is at most 512 px (a smaller one is never enlarged) and stored as WebP or PNG.

## Pipeline (apps/server/src/logo)

1. `image.ts` (unchanged idea, first line of defence, no decoder involved): magic bytes (never the name or Content-Type), file size
   (1 MiB), structural parse of PNG/JPEG/WebP, declared dimensions read from the header and refused BEFORE decoding when over 8192 px
   on a side or over 16 megapixels (`LOGO_LIMITS.maxInputSide`, `maxInputPixels`), APNG/animated WebP refused, metadata and trailing bytes
   cut off. GIF/SVG/text are `unsupported_type`.
2. `normalize.ts`: the sanitised bytes are decoded by sharp (libvips) with `limitInputPixels` = 16 MP, `sequentialRead`,
   `failOn: 'error'`, `animated: false`, a 10 s timeout, one libvips thread and no operation cache. EXIF orientation is applied (`rotate()`),
   colour is converted to sRGB (CMYK and ICC profiles included), scaled with `fit: inside`, `withoutEnlargement`. Output: lossy WebP
   (quality 90, alpha lossless; ladder 75/55/35 when a noisy picture is above 512 KiB) and PNG, the smaller one wins. Metadata (EXIF/GPS/ICC/XMP) is
   not written: sharp keeps none by default.
3. Stored: `image/webp` or `image/png`, width and height <= 512, at most 512 KiB (`LOGO_LIMITS.maxStoredBytes`; the board's service worker
   caches up to the same size). Content addressing, ETag and cache headers are unchanged. Old stored logos (<= 512 KiB, up to 2000 px) stay valid; no data
   migration and no schema change.

## Why sharp

- Prebuilt libvips for linux-x64 glibc comes as the optional dependency `@img/sharp-linux-x64`: no install script, so `npm ci --ignore-scripts`
  of `deploy.sh` works; Ubuntu 22.04 VPS is supported. Installed and exercised here (WSL, Node 20), `npm audit --omit=dev`: 0 vulnerabilities.
- Alternatives: `jimp` (pure JS, slow, no WebP encode of quality, high memory), `@napi-rs/canvas` (large, Skia, wider surface), `pngjs` + `jpeg-js`
  (no WebP). A hand-written decoder is a bigger risk than a maintained libvips.
- Risk accepted: a native decoder parses the picture. It only sees bytes that already passed the structural checks, size and pixel
  limits, runs behind the owner-only upload route with rate limits, and its output is what is stored (a polyglot or script after the image does not survive a re-encode).
- Operations: libvips needs glibc 2.26+ and SSE4.2 (deploy/README.md). The build keeps `sharp` external (listed in server `dependencies`).

## Format choice

WebP (with alpha) is usually 2-5 times smaller than PNG for photos and gradients; PNG wins for flat logos with sharp edges. Both are encoded
and the smaller is stored; every browser that runs the board supports both.

## Review follow-ups (2026-12-09)

- Load: `logoGate` (normalize.ts) lets 2 conversions run at once for the whole process (cabinet and platform routes share it), 6 wait, the rest get 503 `logo_busy` with `Retry-After: 2`. The platform `PUT /clients/:id/logo` has a limit of 10 per minute per platform user (429), like the tenant route.
- A picture that does not fit 512 KiB even at the lowest WebP quality is refused as `too_complex` (400, "Зображення занадто складне: спростіть його або зменште розміри"), not `too_large`.
- Errors: format or damage problems are `corrupt` (400); timeouts and memory failures are logged (`inputBytes` and the error, never the file) and answered 500 `logo_processing_failed`.
- sharp settings live in one `initImageLibrary()` (process-wide): no cache, 1 thread, only PNG/JPEG/WebP buffer loaders unblocked; result sizes come from the encoder's `info`.
