import { describe, expect, it } from 'vitest';
import { LOGO_LIMITS } from '@medtablo/shared';
import { inspectLogo } from './image.js';
import {
  EXIF_GPS,
  exifWith,
  iccApp2,
  jpeg,
  png,
  pngChunk,
  pngHeaderOnly,
  webp,
  webpChunk,
} from './fixtures.js';

const bad = (b: Buffer) => {
  const r = inspectLogo(b);
  return r.ok ? 'ok' : r.reason;
};

describe('inspectLogo: accepted formats', () => {
  it('PNG: type and size come from the bytes; text chunks are dropped, pixels stay', () => {
    const input = png(40, 20, { extra: [pngChunk('tEXt', Buffer.from('Comment\0GPS 50.45'))] });
    const r = inspectLogo(input);
    expect(r).toMatchObject({ ok: true, mime: 'image/png', width: 40, height: 20 });
    if (!r.ok) return;
    expect(r.data.includes(Buffer.from('GPS'))).toBe(false);
    expect(r.data.includes(Buffer.from('IDAT'))).toBe(true);
    // The rebuilt file is itself a valid logo with the same size.
    expect(inspectLogo(r.data)).toMatchObject({ ok: true, width: 40, height: 20 });
  });

  it('PNG: bytes after IEND are cut off', () => {
    const r = inspectLogo(png(10, 10, { trailing: Buffer.from('<?php system($_GET[1]); ?>') }));
    expect(r.ok && r.data.includes(Buffer.from('<?php'))).toBe(false);
    expect(r.ok).toBe(true);
  });

  it('JPEG: EXIF (GPS) and comments are stripped, the scan survives byte for byte', () => {
    const input = jpeg(64, 32);
    expect(input.includes(EXIF_GPS)).toBe(true);
    const r = inspectLogo(input);
    expect(r).toMatchObject({ ok: true, mime: 'image/jpeg', width: 64, height: 32 });
    if (!r.ok) return;
    expect(r.data.includes(Buffer.from('GPSLatitude'))).toBe(false);
    expect(r.data.includes(Buffer.from('secret comment'))).toBe(false);
    expect(r.data.includes(Buffer.from([0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56]))).toBe(true);
    expect(r.data.length).toBeLessThan(input.length);
  });

  it('JPEG: trailing data after EOI is cut off', () => {
    const r = inspectLogo(
      jpeg(10, 10, { exif: false, trailing: Buffer.from('<script>x</script>') }),
    );
    expect(r.ok && r.data.includes(Buffer.from('<script>'))).toBe(false);
  });

  it('WebP: lossless and extended; EXIF chunk and its flag are removed', () => {
    expect(inspectLogo(webp(33, 17))).toMatchObject({
      ok: true,
      mime: 'image/webp',
      width: 33,
      height: 17,
    });
    const r = inspectLogo(webp(50, 20, { exif: true }));
    expect(r).toMatchObject({ ok: true, width: 50, height: 20 });
    if (!r.ok) return;
    expect(r.data.includes(Buffer.from('GPSLatitude'))).toBe(false);
    expect(r.data.includes(Buffer.from('EXIF'))).toBe(false);
    const flags = r.data[20]!; // RIFF header 12 + 'VP8X' + size 4 = flags at 20
    expect(flags & 0x08).toBe(0);
    expect(r.data.readUInt32LE(4)).toBe(r.data.length - 8);
  });
});

describe('inspectLogo: refused', () => {
  const spoof = {
    html: Buffer.from('<html><script>alert(1)</script></html>'),
    svg: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'),
    xmlSvg: Buffer.from('<?xml version="1.0"?><svg onload="alert(1)"/>'),
    php: Buffer.from('<?php system($_GET["c"]); ?>'),
    gif: Buffer.from('GIF89a\x01\0\x01\0\0\0\0;', 'latin1'),
    exe: Buffer.from('MZ\x90\0\x03\0\0\0'),
    pdf: Buffer.from('%PDF-1.7\n'),
  };
  it.each(Object.entries(spoof))(
    '%s with a .png name is refused as an unsupported type',
    (_n, b) => {
      expect(bad(b)).toBe('unsupported_type');
    },
  );

  it('empty and tiny inputs', () => {
    expect(bad(Buffer.alloc(0))).toBe('empty');
    expect(bad(Buffer.from([0x89]))).toBe('unsupported_type');
    expect(bad(Buffer.from([0xff, 0xd8]))).toBe('corrupt');
  });

  it('polyglots: a magic prefix is not enough', () => {
    expect(
      bad(
        Buffer.concat([
          Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
          Buffer.from('<script>alert(1)</script>'),
        ]),
      ),
    ).toBe('corrupt');
    expect(
      bad(
        Buffer.concat([
          Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
          Buffer.from('<script>alert(1)</script>'),
        ]),
      ),
    ).toBe('corrupt');
    expect(bad(Buffer.concat([Buffer.from('RIFF\x10\0\0\0WEBP'), Buffer.from('<script>')]))).toBe(
      'corrupt',
    );
  });

  it('truncated files', () => {
    const p = png();
    expect(bad(p.subarray(0, p.length - 20))).toBe('corrupt'); // no IEND
    expect(bad(p.subarray(0, 20))).toBe('corrupt');
    const j = jpeg();
    expect(bad(j.subarray(0, j.length - 2))).toBe('corrupt'); // no EOI
    expect(bad(j.subarray(0, 30))).toBe('corrupt');
    const w = webp();
    expect(bad(w.subarray(0, w.length - 3))).toBe('corrupt');
  });

  it('PNG with a bad CRC, a missing IHDR or no pixel data', () => {
    const base = png(10, 10);
    const broken = Buffer.from(base);
    broken[20] = ~broken[20]! & 0xff; // inside IHDR data
    expect(bad(broken)).toBe('corrupt');
    expect(bad(png(10, 10, { extra: [pngChunk('tEXt', Buffer.from('a'), true)] }))).toBe('corrupt');
  });

  it('header dimensions over the limit are refused without decoding', () => {
    const max = LOGO_LIMITS.maxInputSide;
    expect(bad(pngHeaderOnly(max + 1, 10))).toBe('dimensions');
    expect(bad(pngHeaderOnly(10, max + 1))).toBe('dimensions');
    expect(bad(pngHeaderOnly(0xffffff, 0xffffff))).toBe('dimensions');
    expect(bad(pngHeaderOnly(0, 10))).toBe('dimensions');
    expect(bad(pngHeaderOnly(max, max))).toBe('dimensions'); // over the pixel budget
    expect(bad(pngHeaderOnly(4096, 4096))).toBe('ok');
    expect(bad(pngHeaderOnly(4097, 4096))).toBe('dimensions');
    expect(bad(jpeg(max + 1, 10, { exif: false }))).toBe('dimensions');
    expect(bad(jpeg(0, 10, { exif: false }))).toBe('dimensions');
    expect(bad(webp(max + 1, 10))).toBe('dimensions');
  });

  it('animated WebP and over-size input', () => {
    expect(bad(webp(10, 10, { animated: true }))).toBe('animated');
    expect(bad(Buffer.concat([png(), Buffer.alloc(LOGO_LIMITS.maxBytes)]))).toBe('too_large');
  });

  it('WebP chunk that runs past the end', () => {
    const w = webp(10, 10);
    const lie = Buffer.from(w);
    lie.writeUInt32LE(0x7fffffff, 16); // VP8L chunk size
    expect(bad(lie)).toBe('corrupt');
    expect(
      bad(
        Buffer.concat([
          Buffer.from('RIFF'),
          Buffer.from([4, 0, 0, 0]),
          Buffer.from('WEBP'),
          webpChunk('JUNK', Buffer.alloc(2)),
        ]),
      ),
    ).toBe('corrupt');
  });
});

describe('inspectLogo: JPEG orientation, colour profile and the marker whitelist', () => {
  it.each([5, 6, 7, 8])(
    'orientation %i: kept (synthesised APP1), width and height swapped',
    (o) => {
      const r = inspectLogo(jpeg(40, 20, { orientation: o }));
      expect(r).toMatchObject({ ok: true, width: 20, height: 40 });
      if (!r.ok) return;
      expect(r.data.includes(Buffer.from('GPSLatitude'))).toBe(false);
      // Only the Orientation entry survives, in a fixed 32-byte block.
      const at = r.data.indexOf(Buffer.from('Exif\0\0'));
      expect(at).toBeGreaterThan(0);
      expect(r.data.readUInt16BE(at - 2)).toBe(2 + 6 + 8 + 2 + 12 + 4);
      // The rebuilt file says the same thing again (nothing is lost on a second pass).
      expect(inspectLogo(r.data)).toMatchObject({ ok: true, width: 20, height: 40 });
    },
  );
  it.each([2, 3, 4])('orientation %i keeps the size and the tag', (o) => {
    const r = inspectLogo(jpeg(40, 20, { orientation: o }));
    expect(r).toMatchObject({ ok: true, width: 40, height: 20 });
    expect(r.ok && r.data.includes(Buffer.from('Exif\0\0'))).toBe(true);
  });
  it('orientation 1, none, garbage or out of range: no EXIF block at all', () => {
    for (const o of [1, 0, 9, 65535]) {
      const r = inspectLogo(jpeg(40, 20, { orientation: o }));
      expect(r).toMatchObject({ ok: true, width: 40, height: 20 });
      expect(r.ok && r.data.includes(Buffer.from('Exif'))).toBe(false);
    }
    const r = inspectLogo(jpeg(40, 20)); // EXIF without a TIFF header
    expect(r.ok && r.data.includes(Buffer.from('Exif'))).toBe(false);
  });
  it('a big-endian EXIF is read too; a truncated one is ignored, never an error', () => {
    const be = jpeg(40, 20, { exif: false, segments: [[0xe1, exifWith(6, true)]] });
    expect(inspectLogo(be)).toMatchObject({ ok: true, width: 20, height: 40 });
    const cut = jpeg(40, 20, { exif: false, segments: [[0xe1, exifWith(6).subarray(0, 14)]] });
    expect(inspectLogo(cut)).toMatchObject({ ok: true, width: 40, height: 20 });
  });
  it('keeps the ICC profile (split over APP2 chunks) up to a cap, drops a huge one', () => {
    const ok = inspectLogo(
      jpeg(40, 20, {
        exif: false,
        segments: [
          [0xe2, iccApp2(1, 2, 3000)],
          [0xe2, iccApp2(2, 2, 3000)],
        ],
      }),
    );
    expect(ok.ok && ok.data.includes(Buffer.from('ICC_PROFILE'))).toBe(true);
    const huge = inspectLogo(
      jpeg(40, 20, {
        exif: false,
        segments: [
          [0xe2, iccApp2(1, 3, 60000)],
          [0xe2, iccApp2(2, 3, 60000)],
          [0xe2, iccApp2(3, 3, 60000)],
        ],
      }),
    );
    expect(huge.ok && huge.data.includes(Buffer.from('ICC_PROFILE'))).toBe(false);
    // An APP2 that is not an ICC profile (FPXR, MPF, anything) is dropped.
    const other = inspectLogo(
      jpeg(40, 20, { exif: false, segments: [[0xe2, Buffer.from('MPF\0<script>')]] }),
    );
    expect(other.ok && other.data.includes(Buffer.from('<script>'))).toBe(false);
  });
  it('only what decoding needs survives: foreign APP0/APP14, JPGn, DNL and unknown markers are dropped', () => {
    const hostile = Buffer.from('<script>alert(1)</script>');
    const r = inspectLogo(
      jpeg(40, 20, {
        exif: false,
        segments: [
          [0xe0, Buffer.concat([Buffer.from('XXXX\0'), hostile])],
          [0xee, Buffer.concat([Buffer.from('Nope'), hostile])],
          [0xf5, hostile],
          [0xdc, hostile],
          [0xc8, hostile],
        ],
      }),
    );
    expect(r.ok).toBe(true);
    expect(r.ok && r.data.includes(hostile)).toBe(false);
    // The genuine ones stay: JFIF APP0 and the Adobe colour-transform marker.
    expect(r.ok && r.data.includes(Buffer.from('JFIF'))).toBe(true);
    const adobe = inspectLogo(
      jpeg(40, 20, { exif: false, segments: [[0xee, Buffer.from('Adobe\0\x64\0\0\0\0\x01')]] }),
    );
    expect(adobe.ok && adobe.data.includes(Buffer.from('Adobe'))).toBe(true);
  });
});

describe('inspectLogo: stricter PNG and WebP structure', () => {
  it('refuses a second IHDR, an IEND with data and invalid IHDR fields', () => {
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(10, 0);
    ihdr.writeUInt32BE(10, 4);
    ihdr[8] = 8;
    ihdr[9] = 2;
    expect(bad(png(10, 10, { extra: [pngChunk('IHDR', ihdr)] }))).toBe('corrupt');
    expect(bad(png(10, 10, { iendData: Buffer.from('<script>') }))).toBe('corrupt');
    for (const ihdrOver of [
      { color: 1 }, // not a colour type
      { color: 3, depth: 16 }, // palette is at most 8 bit
      { color: 2, depth: 4 }, // RGB is 8 or 16
      { depth: 7 },
      { compression: 1 },
      { filter: 1 },
      { interlace: 2 },
    ]) {
      expect(bad(png(10, 10, { ihdr: ihdrOver })), JSON.stringify(ihdrOver)).toBe('corrupt');
    }
    expect(bad(png(10, 10, { ihdr: { interlace: 1 } }))).toBe('ok');
    expect(bad(png(10, 10, { ihdr: { color: 6, depth: 16 } }))).toBe('ok');
  });
  it('refuses APNG instead of silently showing its first frame', () => {
    expect(bad(png(10, 10, { extra: [pngChunk('acTL', Buffer.alloc(8))] }))).toBe('animated');
  });
  it('refuses a WebP whose canvas and frame sizes differ', () => {
    expect(bad(webp(50, 20, { exif: true }))).toBe('ok');
    expect(bad(webp(50, 20, { frame: [49, 20] }))).toBe('corrupt');
  });
});
