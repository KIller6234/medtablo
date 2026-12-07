// Test fixtures (not a test file): tiny structurally valid PNG / JPEG / WebP files and hostile ones.
import { deflateSync } from 'node:zlib';
import { crc32 } from './image.js';

const u32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n >>> 0);
  return b;
};
export const pngChunk = (type: string, data: Buffer = Buffer.alloc(0), badCrc = false) => {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  return Buffer.concat([u32(data.length), body, u32(badCrc ? 0 : crc32(body))]);
};
export const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** A real, decodable solid RGB PNG (the IDAT holds the pixels), plus optional extra chunks. */
export function png(
  w = 40,
  h = 20,
  opts: {
    extra?: Buffer[];
    trailing?: Buffer;
    rgb?: [number, number, number];
    /** IHDR overrides (the pixel data stays RGB 8-bit: only the structure is under test). */
    ihdr?: {
      depth?: number;
      color?: number;
      compression?: number;
      filter?: number;
      interlace?: number;
    };
    iendData?: Buffer;
  } = {},
): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = opts.ihdr?.depth ?? 8; // bit depth
  ihdr[9] = opts.ihdr?.color ?? 2; // RGB
  ihdr[10] = opts.ihdr?.compression ?? 0;
  ihdr[11] = opts.ihdr?.filter ?? 0;
  ihdr[12] = opts.ihdr?.interlace ?? 0;
  const [r, g, b] = opts.rgb ?? [10, 110, 200];
  // Declared-size images that are huge would make a huge raw buffer: callers of the "huge" case
  // pass a header-only size through `pngHeaderOnly`.
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3)]);
  for (let x = 0; x < w; x++) row.set([r, g, b], 1 + x * 3);
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  return Buffer.concat([
    PNG_SIG,
    pngChunk('IHDR', ihdr),
    ...(opts.extra ?? []),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', opts.iendData),
    opts.trailing ?? Buffer.alloc(0),
  ]);
}

/** Valid structure, a tiny IDAT, but the header claims `w` x `h` (a decompression-bomb shape). */
export function pngHeaderOnly(w: number, h: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    PNG_SIG,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(Buffer.alloc(8))),
    pngChunk('IEND'),
  ]);
}

const seg = (marker: number, payload: Buffer) => {
  const len = Buffer.alloc(2);
  len.writeUInt16BE(payload.length + 2);
  return Buffer.concat([Buffer.from([0xff, marker]), len, payload]);
};
export const EXIF_GPS = Buffer.from('Exif\0\0GPSLatitude=50.45;GPSLongitude=30.52', 'latin1');

/** Minimal EXIF block: Orientation plus a GPS-looking text after it. */
export function exifWith(orientation: number, bigEndian = false): Buffer {
  const tiff = Buffer.alloc(8 + 2 + 12 + 4);
  tiff.write(bigEndian ? 'MM' : 'II', 0, 'latin1');
  const w16 = (v: number, at: number) =>
    bigEndian ? tiff.writeUInt16BE(v, at) : tiff.writeUInt16LE(v, at);
  const w32 = (v: number, at: number) =>
    bigEndian ? tiff.writeUInt32BE(v, at) : tiff.writeUInt32LE(v, at);
  w16(42, 2);
  w32(8, 4);
  w16(1, 8); // one entry
  w16(0x0112, 10); // Orientation
  w16(3, 12); // SHORT
  w32(1, 14);
  w16(orientation, 18);
  return Buffer.concat([
    Buffer.from('Exif\0\0', 'latin1'),
    tiff,
    Buffer.from('GPSLatitude=50.45;GPSLongitude=30.52'),
  ]);
}
export const iccApp2 = (seq: number, count: number, size: number) =>
  Buffer.concat([
    Buffer.from('ICC_PROFILE\0', 'latin1'),
    Buffer.from([seq, count]),
    Buffer.alloc(size, 7),
  ]);

/** Structurally valid baseline JPEG (header, EXIF/COM segments, one scan with FF00 stuffing). */
export function jpeg(
  w = 40,
  h = 20,
  opts: {
    exif?: boolean;
    trailing?: Buffer;
    orientation?: number;
    /** Extra segments right after APP0: `[marker, payload]`. */
    segments?: [number, Buffer][];
  } = {},
): Buffer {
  const sof = Buffer.alloc(15);
  sof[0] = 8;
  sof.writeUInt16BE(h, 1);
  sof.writeUInt16BE(w, 3);
  sof[5] = 3;
  sof.set([1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1], 6);
  const exif = opts.orientation !== undefined ? exifWith(opts.orientation) : EXIF_GPS;
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    seg(0xe0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'latin1')),
    ...(opts.exif === false ? [] : [seg(0xe1, exif), seg(0xfe, Buffer.from('secret comment'))]),
    ...(opts.segments ?? []).map(([m, p]) => seg(m, p)),
    seg(0xdb, Buffer.alloc(65, 1)),
    seg(0xc0, sof),
    seg(0xc4, Buffer.concat([Buffer.from([0]), Buffer.alloc(16), Buffer.alloc(0)])),
    seg(0xda, Buffer.from([3, 1, 0, 2, 0x11, 3, 0x11, 0, 63, 0])),
    Buffer.from([0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56]), // entropy data: stuffing and an RST marker
    Buffer.from([0xff, 0xd9]),
    opts.trailing ?? Buffer.alloc(0),
  ]);
}

const riff = (chunks: Buffer[]) => {
  const body = Buffer.concat([Buffer.from('WEBP'), ...chunks]);
  const head = Buffer.alloc(8);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
};
export const webpChunk = (fourcc: string, data: Buffer) => {
  const head = Buffer.alloc(8);
  head.write(fourcc, 0, 'latin1');
  head.writeUInt32LE(data.length, 4);
  return Buffer.concat([head, data, data.length % 2 ? Buffer.alloc(1) : Buffer.alloc(0)]);
};
const vp8l = (w: number, h: number) => {
  const d = Buffer.alloc(10);
  d[0] = 0x2f;
  const bits = (w - 1) | ((h - 1) << 14);
  d.writeUInt32LE(bits >>> 0, 1);
  return webpChunk('VP8L', d);
};
export function webp(
  w = 40,
  h = 20,
  opts: { exif?: boolean; animated?: boolean; frame?: [number, number] } = {},
): Buffer {
  if (!opts.exif && !opts.animated && !opts.frame) return riff([vp8l(w, h)]);
  const x = Buffer.alloc(10);
  x[0] = (opts.exif ? 0x08 : 0) | (opts.animated ? 0x02 : 0) | 0x10; // alpha flag stays
  x.writeUIntLE(w - 1, 4, 3);
  x.writeUIntLE(h - 1, 7, 3);
  return riff([
    webpChunk('VP8X', x),
    vp8l(...(opts.frame ?? [w, h])),
    ...(opts.exif ? [webpChunk('EXIF', Buffer.from('GPSLatitude=50.45'))] : []),
  ]);
}
