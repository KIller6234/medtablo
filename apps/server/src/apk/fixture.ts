// Builds a tiny ZIP that looks like an APK for tests: a compiled (binary) AndroidManifest.xml with a
// package and a versionCode, plus a dummy classes.dex. NOT a real or signed application. Used by the
// server tests and the e2e spec.
import { Buffer } from 'node:buffer';
import { deflateRawSync } from 'node:zlib';

export const FIXTURE_PACKAGE = 'ua.medtablo.player';

function crc32(buf: Buffer): number {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

/** A minimal binary manifest: <manifest android:versionCode=N package="...">. UTF-16 string pool. */
export function fakeManifest(
  packageName: string,
  versionCode: number,
  utf8 = false,
  opts: { noNamespace?: boolean } = {},
): Buffer {
  const strings = [
    'versionCode',
    'package',
    'manifest',
    packageName,
    'http://schemas.android.com/apk/res/android',
  ];
  const encoded = strings.map((s) => {
    if (utf8) {
      const b = Buffer.from(s, 'utf8');
      return Buffer.concat([Buffer.from([s.length, b.length]), b, Buffer.from([0])]);
    }
    const b = Buffer.from(s, 'utf16le');
    const head = Buffer.alloc(2);
    head.writeUInt16LE(s.length, 0);
    return Buffer.concat([head, b, Buffer.alloc(2)]);
  });
  let offset = 0;
  const offsets = Buffer.alloc(strings.length * 4);
  encoded.forEach((e, i) => {
    offsets.writeUInt32LE(offset, i * 4);
    offset += e.length;
  });
  let data = Buffer.concat(encoded);
  while (data.length % 4 !== 0) data = Buffer.concat([data, Buffer.from([0])]);
  const poolHead = Buffer.alloc(28);
  const poolSize = 28 + offsets.length + data.length;
  poolHead.writeUInt16LE(0x0001, 0);
  poolHead.writeUInt16LE(28, 2);
  poolHead.writeUInt32LE(poolSize, 4);
  poolHead.writeUInt32LE(strings.length, 8);
  poolHead.writeUInt32LE(utf8 ? 0x100 : 0, 16);
  poolHead.writeUInt32LE(28 + offsets.length, 20);
  const pool = Buffer.concat([poolHead, offsets, data]);

  const attr = (ns: number, name: number, type: number, value: number) => {
    const a = Buffer.alloc(20);
    a.writeInt32LE(ns, 0);
    a.writeInt32LE(name, 4);
    a.writeInt32LE(type === 0x03 ? value : -1, 8);
    a.writeUInt16LE(8, 12);
    a[15] = type;
    a.writeUInt32LE(value >>> 0, 16);
    return a;
  };
  const attrs = Buffer.concat([
    attr(opts.noNamespace ? -1 : 4, 0, 0x10, versionCode),
    attr(-1, 1, 0x03, 3),
  ]);
  const start = Buffer.alloc(36);
  start.writeUInt16LE(0x0102, 0);
  start.writeUInt16LE(16, 2);
  start.writeUInt32LE(36 + attrs.length, 4);
  start.writeInt32LE(1, 8);
  start.writeInt32LE(-1, 12);
  start.writeInt32LE(-1, 16);
  start.writeInt32LE(2, 20);
  start.writeUInt16LE(20, 24);
  start.writeUInt16LE(20, 26);
  start.writeUInt16LE(2, 28);
  const end = Buffer.alloc(24);
  end.writeUInt16LE(0x0103, 0);
  end.writeUInt16LE(16, 2);
  end.writeUInt32LE(24, 4);
  end.writeInt32LE(2, 20);
  const body = Buffer.concat([pool, start, attrs, end]);
  const head = Buffer.alloc(8);
  head.writeUInt16LE(0x0003, 0);
  head.writeUInt16LE(8, 2);
  head.writeUInt32LE(8 + body.length, 4);
  return Buffer.concat([head, body]);
}

export interface FakeApkOptions {
  entries?: Record<string, Buffer | string>;
  /** Changes the file bytes (and so the sha256) without changing the manifest. */
  seed?: string;
  packageName?: string;
  versionCode?: number;
  deflate?: boolean;
  utf8Pool?: boolean;
  /** versionCode without the android namespace (must be refused). */
  noNamespace?: boolean;
}

export function fakeApk(opts: FakeApkOptions = {}): Buffer {
  const entries = opts.entries ?? {
    'AndroidManifest.xml': fakeManifest(
      opts.packageName ?? FIXTURE_PACKAGE,
      opts.versionCode ?? 1,
      opts.utf8Pool ?? false,
      { noNamespace: opts.noNamespace ?? false },
    ),
    'classes.dex': `dex${opts.seed ?? ''}`,
  };
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(entries)) {
    const raw = Buffer.from(content);
    const data = opts.deflate ? deflateRawSync(raw) : raw;
    const method = opts.deflate ? 8 : 0;
    const nameBuf = Buffer.from(name, 'latin1');
    const crc = crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(method, 10);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(data.length, 20);
    cen.writeUInt32LE(raw.length, 24);
    cen.writeUInt16LE(nameBuf.length, 28);
    cen.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, data);
    central.push(cen, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(entries).length, 8);
  eocd.writeUInt16LE(Object.keys(entries).length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}
