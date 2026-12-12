import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fakeApk } from './fixture.js';
import { parseManifestIdentity } from './axml.js';
import { inspectApk } from './zip-inspect.js';

let dir = '';
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'apk-inspect-'));
});
afterAll(async () => rm(dir, { recursive: true, force: true }));

const check = async (name: string, data: Buffer) => {
  const p = join(dir, name);
  await writeFile(p, data);
  return inspectApk(p);
};

describe('inspectApk', () => {
  it('accepts a zip with AndroidManifest.xml', async () => {
    expect(await check('ok.apk', fakeApk({ versionCode: 42 }))).toEqual({
      ok: true,
      packageName: 'ua.medtablo.player',
      versionCode: 42,
    });
  });

  it('reads a deflated manifest and a UTF-8 string pool', async () => {
    expect(await check('def.apk', fakeApk({ deflate: true, versionCode: 7 }))).toMatchObject({
      ok: true,
      versionCode: 7,
    });
    expect(await check('u8.apk', fakeApk({ utf8Pool: true, packageName: 'a.b' }))).toMatchObject({
      ok: true,
      packageName: 'a.b',
    });
  });

  it('refuses a manifest that is not a binary manifest', async () => {
    const r = await check(
      'plain.apk',
      fakeApk({ entries: { 'AndroidManifest.xml': '<manifest/>' } }),
    );
    expect(r).toEqual({ ok: false, reason: 'bad_manifest' });
  });

  it('refuses a deflated manifest that inflates beyond its claimed size', async () => {
    const full = fakeApk({ deflate: true });
    const cen = full.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    full.writeUInt32LE(full.readUInt32LE(cen + 24) + 1, cen + 24);
    expect(await check('lie.apk', full)).toEqual({ ok: false, reason: 'bad_manifest' });
  });

  it('refuses a zip without a manifest', async () => {
    const r = await check('nomanifest.apk', fakeApk({ entries: { 'a.txt': 'x' } }));
    expect(r).toEqual({ ok: false, reason: 'no_manifest' });
  });

  it('refuses a manifest hidden in a sub folder (spoofed name)', async () => {
    const r = await check('sub.apk', fakeApk({ entries: { 'x/AndroidManifest.xml': 'x' } }));
    expect(r).toMatchObject({ ok: false });
  });

  it('refuses non-zip content with an APK name', async () => {
    expect(
      await check('text.apk', Buffer.from('<html>not an apk at all, just text</html>')),
    ).toEqual({
      ok: false,
      reason: 'not_zip',
    });
  });

  it('refuses an empty and a truncated file', async () => {
    expect(await check('empty.apk', Buffer.alloc(0))).toMatchObject({ ok: false });
    const full = fakeApk();
    expect(await check('cut.apk', full.subarray(0, full.length - 10))).toMatchObject({ ok: false });
  });

  it('refuses a central directory that points outside the file', async () => {
    const full = fakeApk();
    full.writeUInt32LE(0x7fffffff, full.length - 22 + 16);
    expect(await check('badoff.apk', full)).toMatchObject({ ok: false });
  });

  it('refuses a claimed manifest size of a bomb without reading it', async () => {
    const full = fakeApk();
    const cen = full.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    full.writeUInt32LE(0x7fffffff, cen + 24);
    expect(await check('bomb.apk', full)).toEqual({ ok: false, reason: 'bad_manifest' });
  });

  it('refuses two AndroidManifest.xml entries', async () => {
    const one = fakeApk();
    const cen = one.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    const first = one.subarray(cen, cen + 46 + 'AndroidManifest.xml'.length);
    const eocd = one.length - 22;
    const dup = Buffer.concat([one.subarray(0, eocd), first, one.subarray(eocd)]);
    dup.writeUInt16LE(
      dup.readUInt16LE(eocd + dup.length - one.length + 10) + 1,
      eocd + first.length + 10,
    );
    dup.writeUInt16LE(dup.readUInt16LE(eocd + first.length + 8) + 1, eocd + first.length + 8);
    dup.writeUInt32LE(
      dup.readUInt32LE(eocd + first.length + 12) + first.length,
      eocd + first.length + 12,
    );
    expect(await check('dup.apk', dup)).toEqual({ ok: false, reason: 'duplicate_manifest' });
  });

  it('refuses a local header that names another entry than the directory', async () => {
    const full = fakeApk();
    full.write('AndroidManifesX.xml', 30, 'latin1');
    expect(await check('name.apk', full)).toEqual({ ok: false, reason: 'bad_manifest' });
  });

  it('refuses a versionCode outside the android namespace', async () => {
    expect(await check('ns.apk', fakeApk({ noNamespace: true }))).toEqual({
      ok: false,
      reason: 'bad_manifest',
    });
  });

  it('rejects a pool whose entries all point at one huge string, fast and without memory growth', async () => {
    const huge = Buffer.alloc(4 * 1024 * 1024, 0x61);
    const count = 20_000;
    const head = Buffer.alloc(28);
    const offsets = Buffer.alloc(count * 4); // every offset 0
    const strBytes = Buffer.alloc(2 + huge.length + 2);
    strBytes.writeUInt16LE(0x8000 | (huge.length >> 16), 0);
    strBytes.writeUInt16LE(huge.length & 0xffff, 2);
    huge.copy(strBytes, 4);
    const poolSize = 28 + offsets.length + strBytes.length;
    head.writeUInt16LE(1, 0);
    head.writeUInt16LE(28, 2);
    head.writeUInt32LE(poolSize, 4);
    head.writeUInt32LE(count, 8);
    head.writeUInt32LE(28 + offsets.length, 20);
    const pool = Buffer.concat([head, offsets, strBytes]);
    const el = Buffer.alloc(36 + 20);
    el.writeUInt16LE(0x0102, 0);
    el.writeUInt16LE(16, 2);
    el.writeUInt32LE(el.length, 4);
    el.writeUInt16LE(20, 24);
    el.writeUInt16LE(20, 26);
    el.writeUInt16LE(1, 28);
    const body = Buffer.concat([pool, el]);
    const hdr = Buffer.alloc(8);
    hdr.writeUInt16LE(3, 0);
    hdr.writeUInt16LE(8, 2);
    hdr.writeUInt32LE(8 + body.length, 4);
    const manifest = Buffer.concat([hdr, body]);
    const before = process.memoryUsage().rss;
    const t0 = Date.now();
    expect(parseManifestIdentity(manifest)).toBeNull();
    expect(Date.now() - t0).toBeLessThan(500);
    expect(process.memoryUsage().rss - before).toBeLessThan(100 * 1024 * 1024);
  });
});
