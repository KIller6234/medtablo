// Organization logo STRUCTURAL validation and sanitising (task A.1, ADR 0016); first line of defence,
// normalize.ts (sharp, ADR 0020) decodes and re-encodes the result. This step needs no image library: the file is
// recognised by its MAGIC BYTES (never by name or Content-Type), parsed structurally (PNG chunks,
// JPEG segments, WebP RIFF chunks), the pixel size is read from the header without decoding, and
// the file is REBUILT from the parts that draw the picture. Metadata (EXIF/GPS, XMP, text chunks,
// comments), trailing bytes and unknown segments never reach the database. A polyglot whose script sits
// AFTER the image end or in a metadata/unknown segment is destroyed; script text inside segments that
// decoding needs (a JPEG quantisation table, a PNG IDAT with a valid CRC) is NOT removed: it is inert
// because the route serves the validated Content-Type with nosniff and a sandbox CSP (ADR 0016).
// Colour and geometry are preserved: PNG gAMA/cHRM/sRGB/iCCP, JPEG ICC profile (capped) and the EXIF
// Orientation tag (as a synthesised 32-byte APP1: the rest of EXIF, GPS included, is dropped).
import { LOGO_LIMITS, type LogoMime } from '@medtablo/shared';

export type LogoRefusal =
  | 'empty'
  | 'too_large'
  | 'too_complex'
  | 'unsupported_type'
  | 'corrupt'
  | 'dimensions'
  | 'animated';

export type LogoResult =
  | { ok: true; mime: LogoMime; width: number; height: number; data: Buffer }
  | { ok: false; reason: LogoRefusal };

const refuse = (reason: LogoRefusal): LogoResult => ({ ok: false, reason });

let crcTable: Uint32Array | undefined;
/** CRC-32 (the PNG polynomial). */
export function crc32(buf: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (const byte of buf) c = crcTable[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Declared INPUT size: refused before any decoder sees the file (ADR 0020). */
const sizeOk = (w: number, h: number) =>
  w >= 1 &&
  h >= 1 &&
  w <= LOGO_LIMITS.maxInputSide &&
  h <= LOGO_LIMITS.maxInputSide &&
  w * h <= LOGO_LIMITS.maxInputPixels;

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** Chunks that draw the picture (and its colours); everything else is metadata and is dropped. */
const PNG_KEEP = new Set(['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND', 'gAMA', 'cHRM', 'sRGB', 'iCCP']);

/** Valid bit depths per PNG colour type. */
const PNG_DEPTHS: Record<number, number[]> = {
  0: [1, 2, 4, 8, 16],
  2: [8, 16],
  3: [1, 2, 4, 8],
  4: [8, 16],
  6: [8, 16],
};

function cleanPng(b: Buffer): LogoResult {
  let pos = 8;
  const out: Buffer[] = [PNG_SIG];
  let width = 0;
  let height = 0;
  let idat = false;
  let first = true;
  while (pos + 12 <= b.length) {
    const len = b.readUInt32BE(pos);
    const end = pos + 12 + len;
    if (len > 0x7fffffff || end > b.length) return refuse('corrupt');
    const type = b.toString('latin1', pos + 4, pos + 8);
    if (crc32(b.subarray(pos + 4, pos + 8 + len)) !== b.readUInt32BE(pos + 8 + len))
      return refuse('corrupt');
    if (first) {
      if (type !== 'IHDR' || len !== 13) return refuse('corrupt');
      width = b.readUInt32BE(pos + 8);
      height = b.readUInt32BE(pos + 12);
      if (!sizeOk(width, height)) return refuse('dimensions');
      const [depth, color, compression, filter, interlace] = [16, 17, 18, 19, 20].map(
        (i) => b[pos + i]!,
      );
      if (!(PNG_DEPTHS[color!]?.includes(depth!) ?? false)) return refuse('corrupt');
      if (compression !== 0 || filter !== 0 || (interlace !== 0 && interlace !== 1)) {
        return refuse('corrupt');
      }
      first = false;
    } else if (type === 'IHDR') {
      return refuse('corrupt');
    }
    if (type === 'acTL' || type === 'fcTL' || type === 'fdAT') return refuse('animated');
    if (type === 'IEND' && len !== 0) return refuse('corrupt');
    if (PNG_KEEP.has(type)) out.push(b.subarray(pos, end));
    if (type === 'IDAT') idat = true;
    pos = end;
    if (type === 'IEND')
      return idat
        ? { ok: true, mime: 'image/png', width, height, data: Buffer.concat(out) }
        : refuse('corrupt');
  }
  return refuse('corrupt'); // no IEND: truncated
}

const SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
/** Markers decoding needs: SOFn, DHT, DAC (0xC4, 0xCC), DQT, DRI. (SOS is handled with its scan.) */
const JPEG_NEEDED = new Set([...SOF, 0xc4, 0xcc, 0xdb, 0xdd]);
const ICC_MAX = 100 * 1024;
const ICC_TAG = Buffer.from('ICC_PROFILE\0', 'latin1');

/** EXIF Orientation (1..8) from the TIFF block after `Exif\0\0`; anything odd is 1. Never throws. */
function exifOrientation(t: Buffer): number {
  if (t.length < 8) return 1;
  const le = t[0] === 0x49 && t[1] === 0x49;
  if (!le && !(t[0] === 0x4d && t[1] === 0x4d)) return 1;
  const r16 = (o: number) => (le ? t.readUInt16LE(o) : t.readUInt16BE(o));
  const r32 = (o: number) => (le ? t.readUInt32LE(o) : t.readUInt32BE(o));
  if (r16(2) !== 42) return 1;
  const ifd = r32(4);
  if (ifd + 2 > t.length) return 1;
  const n = Math.min(r16(ifd), 64);
  for (let i = 0; i < n; i++) {
    const at = ifd + 2 + 12 * i;
    if (at + 12 > t.length) return 1;
    if (r16(at) === 0x0112 && r16(at + 2) === 3 && r32(at + 4) === 1) {
      const v = r16(at + 8);
      return v >= 1 && v <= 8 ? v : 1;
    }
  }
  return 1;
}

/** The only EXIF we keep: a fixed big-endian APP1 holding just the Orientation tag. */
function orientationSegment(o: number): Buffer {
  const tiff = Buffer.alloc(8 + 2 + 12 + 4);
  tiff.write('MM', 0, 'latin1');
  tiff.writeUInt16BE(42, 2);
  tiff.writeUInt32BE(8, 4);
  tiff.writeUInt16BE(1, 8);
  tiff.writeUInt16BE(0x0112, 10);
  tiff.writeUInt16BE(3, 12);
  tiff.writeUInt32BE(1, 14);
  tiff.writeUInt16BE(o, 18);
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const head = Buffer.from([0xff, 0xe1, 0, 0]);
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([head, body]);
}

function cleanJpeg(b: Buffer): LogoResult {
  const app0: Buffer[] = [];
  const icc: Buffer[] = [];
  const tail: Buffer[] = [];
  let orientation = 1;
  let pos = 2;
  let width = 0;
  let height = 0;
  let scans = 0;
  while (pos < b.length) {
    if (b[pos] !== 0xff) return refuse('corrupt');
    while (b[pos] === 0xff && pos < b.length) pos++; // fill bytes
    const marker = b[pos++];
    if (marker === undefined) return refuse('corrupt');
    if (marker === 0xd9) {
      if (scans === 0 || width === 0) return refuse('corrupt');
      if (orientation >= 5) [width, height] = [height, width];
      if (!sizeOk(width, height)) return refuse('dimensions');
      const iccBytes = icc.reduce((n, c) => n + c.length, 0);
      const out = [
        Buffer.from([0xff, 0xd8]),
        ...app0,
        ...(orientation !== 1 ? [orientationSegment(orientation)] : []),
        ...(iccBytes <= ICC_MAX ? icc : []),
        ...tail,
        Buffer.from([0xff, 0xd9]),
      ];
      return { ok: true, mime: 'image/jpeg', width, height, data: Buffer.concat(out) };
    }
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8))
      return refuse('corrupt');
    if (pos + 2 > b.length) return refuse('corrupt');
    const len = b.readUInt16BE(pos);
    if (len < 2 || pos + len > b.length) return refuse('corrupt');
    const segment = b.subarray(pos - 2, pos + len);
    const payload = b.subarray(pos + 2, pos + len);
    if (SOF.has(marker)) {
      if (len < 8) return refuse('corrupt');
      height = b.readUInt16BE(pos + 3);
      width = b.readUInt16BE(pos + 5);
      if (!sizeOk(width, height)) return refuse('dimensions');
    }
    if (marker === 0xe0) {
      // JFIF header only (a fixed 14 bytes: no thumbnail, no free text).
      if (payload.length === 14 && payload.subarray(0, 5).equals(Buffer.from('JFIF\0', 'latin1'))) {
        app0.push(segment);
      }
    } else if (marker === 0xe1) {
      if (payload.subarray(0, 6).equals(Buffer.from('Exif\0\0', 'latin1'))) {
        orientation = exifOrientation(payload.subarray(6));
      }
    } else if (marker === 0xe2) {
      if (payload.subarray(0, 12).equals(ICC_TAG)) icc.push(segment);
    } else if (marker === 0xee) {
      // Adobe colour transform (decoding needs it): exactly `Adobe` + 7 bytes.
      if (payload.length === 12 && payload.subarray(0, 5).equals(Buffer.from('Adobe', 'latin1'))) {
        tail.push(segment);
      }
    } else if (JPEG_NEEDED.has(marker)) {
      tail.push(segment);
    } else if (marker === 0xda) {
      tail.push(segment);
    } // everything else (other APPn, COM, JPGn, DNL, hierarchical markers, reserved) is dropped
    pos += len;
    if (marker === 0xda) {
      // Entropy-coded data: runs until a marker that is neither a stuffed 0xFF00 nor RSTn.
      const start = pos;
      while (pos < b.length) {
        if (b[pos] === 0xff) {
          const next = b[pos + 1];
          if (next === undefined) return refuse('corrupt');
          if (next !== 0x00 && !(next >= 0xd0 && next <= 0xd7) && next !== 0xff) break;
          pos += next === 0xff ? 1 : 2;
        } else pos++;
      }
      tail.push(b.subarray(start, pos));
      scans++;
    }
  }
  return refuse('corrupt'); // no EOI: truncated
}

const u24 = (b: Buffer, at: number) => b.readUIntLE(at, 3);

function cleanWebp(b: Buffer): LogoResult {
  const riffSize = b.readUInt32LE(4);
  if (riffSize < 4 || riffSize + 8 > b.length) return refuse('corrupt');
  const end = riffSize + 8; // anything after the RIFF is dropped
  let pos = 12;
  const kept: Buffer[] = [];
  let width = 0;
  let height = 0;
  let image = false;
  let canvas = false;
  while (pos < end) {
    if (pos + 8 > end) return refuse('corrupt');
    const fourcc = b.toString('latin1', pos, pos + 4);
    const size = b.readUInt32LE(pos + 4);
    const bodyEnd = pos + 8 + size;
    if (bodyEnd > end) return refuse('corrupt');
    const data = b.subarray(pos + 8, bodyEnd);
    const padded = b.subarray(pos, Math.min(end, bodyEnd + (size % 2)));
    if (size % 2 && bodyEnd + 1 > end) return refuse('corrupt');
    if (fourcc === 'VP8X') {
      if (size < 10 || pos !== 12) return refuse('corrupt');
      if (data[0]! & 0x02) return refuse('animated');
      width = u24(data, 4) + 1;
      height = u24(data, 7) + 1;
      canvas = true;
      const copy = Buffer.from(padded);
      copy[8] = copy[8]! & ~(0x20 | 0x08 | 0x04); // ICC profile, EXIF, XMP: removed below
      kept.push(copy);
    } else if (fourcc === 'VP8L') {
      if (size < 5 || data[0] !== 0x2f) return refuse('corrupt');
      const bits = data.readUInt32LE(1);
      const w = (bits & 0x3fff) + 1;
      const h = ((bits >>> 14) & 0x3fff) + 1;
      if (!sizeOk(w, h)) return refuse('dimensions');
      if (!canvas) [width, height] = [w, h];
      else if (w !== width || h !== height) return refuse('corrupt');
      image = true;
      kept.push(padded);
    } else if (fourcc === 'VP8 ') {
      if (size < 10 || data[3] !== 0x9d || data[4] !== 0x01 || data[5] !== 0x2a)
        return refuse('corrupt');
      const w = data.readUInt16LE(6) & 0x3fff;
      const h = data.readUInt16LE(8) & 0x3fff;
      if (!sizeOk(w, h)) return refuse('dimensions');
      if (!canvas) [width, height] = [w, h];
      else if (w !== width || h !== height) return refuse('corrupt');
      image = true;
      kept.push(padded);
    } else if (fourcc === 'ALPH') {
      kept.push(padded);
    } else if (fourcc === 'ANIM' || fourcc === 'ANMF') {
      return refuse('animated');
    } // ICCP, EXIF, XMP and unknown chunks are dropped
    pos = bodyEnd + (size % 2);
  }
  if (!image) return refuse('corrupt');
  if (!sizeOk(width, height)) return refuse('dimensions');
  const body = Buffer.concat([Buffer.from('WEBP'), ...kept]);
  const head = Buffer.alloc(8);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(body.length, 4);
  return { ok: true, mime: 'image/webp', width, height, data: Buffer.concat([head, body]) };
}

/** Validate and sanitise an uploaded logo. `data` of an accepted result is what gets stored. */
export function inspectLogo(input: Buffer): LogoResult {
  if (input.length === 0) return refuse('empty');
  if (input.length > LOGO_LIMITS.maxBytes) return refuse('too_large');
  if (input.length >= 8 && input.subarray(0, 8).equals(PNG_SIG)) return cleanPng(input);
  if (input.length >= 3 && input[0] === 0xff && input[1] === 0xd8 && input[2] === 0xff) {
    return cleanJpeg(input);
  }
  if (input.length >= 2 && input[0] === 0xff && input[1] === 0xd8) return refuse('corrupt');
  if (
    input.length >= 12 &&
    input.toString('latin1', 0, 4) === 'RIFF' &&
    input.toString('latin1', 8, 12) === 'WEBP'
  ) {
    return cleanWebp(input);
  }
  return refuse('unsupported_type');
}
