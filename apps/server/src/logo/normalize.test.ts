import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { LOGO_LIMITS } from '@medtablo/shared';
import { Gate, isProcessingFailure, normalizeLogo } from './normalize.js';
import { png, pngChunk, pngHeaderOnly, webp } from './fixtures.js';

const reason = async (b: Buffer) => {
  const r = await normalizeLogo(b);
  return r.ok ? 'ok' : r.reason;
};
const ok = async (b: Buffer) => {
  const r = await normalizeLogo(b);
  if (!r.ok) throw new Error(`refused: ${r.reason}`);
  return r;
};
const raw = (w: number, h: number, channels: 3 | 4 = 3, seed = 7) => {
  // A blocky pattern: compresses well, so a 4000x4000 file stays under the 1 MiB input limit.
  const buf = Buffer.alloc(w * h * channels);
  for (let i = 0; i < buf.length; i++) {
    const px = Math.floor(i / channels);
    buf[i] = (((px % w) >> 5) ^ (Math.floor(px / w) >> 5)) * seed + (i % channels) * 40;
  }
  return sharp(buf, { raw: { width: w, height: h, channels } });
};
const noise = (w: number, h: number) =>
  sharp(randomBytes(w * h * 3), { raw: { width: w, height: h, channels: 3 } });

describe('normalizeLogo: output', () => {
  it('scales a 4000x4000 picture down to 512 and stores WebP or PNG', async () => {
    const input = await raw(4000, 4000).png({ compressionLevel: 9 }).toBuffer();
    const r = await ok(input);
    expect(Math.max(r.width, r.height)).toBe(LOGO_LIMITS.maxSide);
    expect(['image/webp', 'image/png']).toContain(r.mime);
    expect(r.data.length).toBeLessThanOrEqual(LOGO_LIMITS.maxStoredBytes);
    const meta = await sharp(r.data).metadata();
    expect(meta.width).toBe(r.width);
    expect(meta.height).toBe(r.height);
  });

  it('keeps the aspect ratio of a wide logo', async () => {
    const r = await ok(await raw(1600, 400).jpeg().toBuffer());
    expect([r.width, r.height]).toEqual([512, 128]);
  });

  it('never enlarges a small logo', async () => {
    const r = await ok(png(40, 20));
    expect([r.width, r.height]).toEqual([40, 20]);
  });

  it.each([
    ['PNG', async () => noise(540, 540).png().toBuffer()],
    ['JPEG', async () => noise(540, 540).jpeg({ quality: 100 }).toBuffer()],
    ['WebP', async () => noise(540, 540).webp({ lossless: true }).toBuffer()],
  ])('accepts a ~1 MB %s and stores at most 512 KB', async (_n, make) => {
    const input = await make();
    expect(input.length).toBeGreaterThan(400 * 1024);
    expect(input.length).toBeLessThanOrEqual(LOGO_LIMITS.maxBytes);
    const r = await ok(input);
    expect(r.data.length).toBeLessThanOrEqual(LOGO_LIMITS.maxStoredBytes);
    expect(Math.max(r.width, r.height)).toBeLessThanOrEqual(512);
  });

  it('keeps transparency of a PNG', async () => {
    const input = await sharp({
      create: {
        width: 64,
        height: 64,
        channels: 4,
        background: { r: 255, g: 0, b: 0, alpha: 0.25 },
      },
    })
      .png()
      .toBuffer();
    const r = await ok(input);
    const out = await sharp(r.data).ensureAlpha().raw().toBuffer();
    expect(out[3]).toBeGreaterThan(40);
    expect(out[3]).toBeLessThan(90);
    expect((await sharp(r.data).metadata()).hasAlpha).toBe(true);
  });

  it('applies EXIF orientation and drops EXIF/GPS', async () => {
    const input = await raw(200, 100).jpeg().withMetadata({ orientation: 6 }).toBuffer();
    const r = await ok(input);
    expect([r.width, r.height]).toEqual([100, 200]); // rotated upright
    const meta = await sharp(r.data).metadata();
    expect(meta.exif).toBeUndefined();
    expect(meta.orientation === undefined || meta.orientation === 1).toBe(true);
    expect(r.data.includes(Buffer.from('GPS'))).toBe(false);
  });

  it('converts a CMYK JPEG to sRGB', async () => {
    const input = await raw(80, 80, 3).toColourspace('cmyk').jpeg().toBuffer();
    const r = await ok(input);
    expect((await sharp(r.data).metadata()).space).toBe('srgb');
  });

  it('a script after the end of the image does not survive', async () => {
    const script = Buffer.from('<script>alert(1)</script>');
    for (const base of [
      await raw(30, 30).png().toBuffer(),
      await raw(30, 30).jpeg().toBuffer(),
      await raw(30, 30).webp().toBuffer(),
    ]) {
      const r = await ok(Buffer.concat([base, script]));
      expect(r.data.includes(script)).toBe(false);
      expect(r.data.includes(Buffer.from('<script'))).toBe(false);
    }
  });

  it('a script in a PNG text chunk or a JPEG comment does not survive', async () => {
    const withText = await raw(30, 30).png().toBuffer();
    const chunk = pngChunk('tEXt', Buffer.from('Comment\0<script>x</script>', 'latin1'));
    const at = withText.indexOf(Buffer.from('IDAT')) - 4;
    const dirty = Buffer.concat([withText.subarray(0, at), chunk, withText.subarray(at)]);
    expect(dirty.includes(Buffer.from('<script'))).toBe(true);
    const r = await ok(dirty);
    expect(r.data.includes(Buffer.from('<script'))).toBe(false);
  });
});

describe('normalizeLogo: refused', () => {
  it('SVG and text under a .png name', async () => {
    expect(
      await reason(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>')),
    ).toBe('unsupported_type');
    expect(await reason(Buffer.from('just some text pretending to be logo.png'))).toBe(
      'unsupported_type',
    );
  });

  it('GIF (animated or not)', async () => {
    const gif = await raw(10, 10).gif().toBuffer();
    expect(await reason(gif)).toBe('unsupported_type');
  });

  it('animated WebP', async () => {
    expect(await reason(webp(10, 10, { animated: true }))).toBe('animated');
    const frame = (v: number) =>
      sharp({ create: { width: 20, height: 20, channels: 3, background: { r: v, g: 0, b: 0 } } })
        .png()
        .toBuffer();
    const anim = await sharp([await frame(10), await frame(200)], { join: { animated: true } })
      .webp({ loop: 0, delay: [100, 100] })
      .toBuffer();
    expect(anim.includes(Buffer.from('ANMF'))).toBe(true);
    expect(await reason(anim)).toBe('animated');
  });

  it('truncated and corrupt files', async () => {
    const good = await raw(300, 300).png().toBuffer();
    expect(await reason(good.subarray(0, good.length >> 1))).toBe('corrupt');
    const j = await raw(300, 300).jpeg().toBuffer();
    expect(await reason(j.subarray(0, j.length >> 1))).toBe('corrupt');
    const damaged = Buffer.from(good);
    damaged.fill(0x55, 60, 400);
    expect(await reason(damaged)).toBe('corrupt');
  });

  it('input over 1 MiB', async () => {
    expect(await reason(Buffer.concat([png(), Buffer.alloc(LOGO_LIMITS.maxBytes)]))).toBe(
      'too_large',
    );
  });

  it('decompression bomb: few bytes, huge declared size, refused before decoding', async () => {
    const before = process.memoryUsage().rss;
    const t = Date.now();
    expect(await reason(pngHeaderOnly(30000, 30000))).toBe('dimensions');
    expect(await reason(pngHeaderOnly(8000, 8000))).toBe('dimensions');
    expect(Date.now() - t).toBeLessThan(500);
    expect(process.memoryUsage().rss - before).toBeLessThan(100 * 1024 * 1024);
  });

  it('a real bomb at the limit (4096x4096 of zeros, tiny file) is handled within memory', async () => {
    const bomb = await sharp({
      create: { width: 4096, height: 4096, channels: 3, background: '#000' },
    })
      .png({ compressionLevel: 9 })
      .toBuffer();
    expect(bomb.length).toBeLessThan(50 * 1024);
    const before = process.memoryUsage().rss;
    const r = await ok(bomb);
    expect([r.width, r.height]).toEqual([512, 512]);
    expect(process.memoryUsage().rss - before).toBeLessThan(400 * 1024 * 1024);
  });
});

describe('normalizeLogo: load and failures', () => {
  it('a picture that cannot fit the stored size after compression is too_complex, not too_large', async () => {
    const input = await noise(512, 512).png().toBuffer();
    const r = await normalizeLogo(input, { maxStoredBytes: 2000 });
    expect(r).toEqual({ ok: false, reason: 'too_complex' });
  });

  it('classifies errors: format problems are corrupt, timeouts and memory are failures', () => {
    for (const m of [
      'Input buffer contains unsupported image format',
      'VipsJpeg: premature end of JPEG image',
      'Input image exceeds pixel limit',
    ]) {
      expect(isProcessingFailure(new Error(m))).toBe(false);
    }
    for (const m of ['Processing timed out', 'vips: out of memory', 'Cannot allocate memory']) {
      expect(isProcessingFailure(new Error(m))).toBe(true);
    }
  });

  it('the gate runs 2 at once, queues 6 and refuses the rest with 503 and Retry-After', async () => {
    const input = await raw(1200, 1200).png().toBuffer();
    const results = await Promise.allSettled(
      Array.from({ length: 14 }, () => normalizeLogo(input)),
    );
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(rejected).toHaveLength(6); // 14 - 2 running - 6 waiting
    for (const r of rejected) {
      expect(r.reason).toMatchObject({
        statusCode: 503,
        code: 'logo_busy',
        details: { retryAfterSec: 2 },
      });
    }
    expect(results.filter((r) => r.status === 'fulfilled' && r.value.ok)).toHaveLength(8);
  });

  it('Gate: never more than the limit run at once, a failing job frees its slot', async () => {
    const gate = new Gate(2, 10);
    let active = 0;
    let peak = 0;
    const job = (fail: boolean) => async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      if (fail) throw new Error('x');
      return 1;
    };
    const all = await Promise.allSettled(
      Array.from({ length: 8 }, (_v, i) => gate.run(job(i % 3 === 0))),
    );
    expect(peak).toBe(2);
    expect(all.filter((r) => r.status === 'fulfilled')).toHaveLength(5);
    expect(await gate.run(async () => 'again')).toBe('again');
  });
});
