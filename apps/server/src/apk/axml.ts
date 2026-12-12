// Reads `package` and `android:versionCode` from a compiled (binary) AndroidManifest.xml (AXML).
// Only the string pool and the first <manifest> start element are read; every offset is bounds
// checked and a malformed file gives null, never an exception.
const RES_XML = 0x0003;
const STRING_POOL = 0x0001;
const START_ELEMENT = 0x0102;
const UTF8_FLAG = 0x100;
const TYPE_STRING = 0x03;
const TYPE_INT_DEC = 0x10;
const TYPE_INT_HEX = 0x11;
const MAX_STRINGS = 20_000;

export interface ManifestIdentity {
  packageName: string;
  versionCode: number;
}

/** Decoded text of all strings we look at together; a pool pointing many entries at one huge string trips it. */
const MAX_DECODED_BYTES = 1024 * 1024;
const ANDROID_NS = 'http://schemas.android.com/apk/res/android';

type Pool = (index: number) => string | null;

/** A lazy string pool: only the requested indices are decoded, with a total byte budget. */
function readPool(buf: Buffer, at: number, size: number): Pool | null {
  if (size < 28 || at + size > buf.length) return null;
  const count = buf.readUInt32LE(at + 8);
  const flags = buf.readUInt32LE(at + 16);
  const start = buf.readUInt32LE(at + 20);
  if (count > MAX_STRINGS || 28 + count * 4 > size || start > size) return null;
  const utf8 = (flags & UTF8_FLAG) !== 0;
  const limit = at + size;
  let budget = MAX_DECODED_BYTES;
  const spend = (n: number): void => {
    budget -= n;
    if (budget < 0) throw new Error('string pool budget exceeded');
  };
  return (i) => {
    if (i < 0 || i >= count) return null;
    let p = at + start + buf.readUInt32LE(at + 28 + i * 4);
    if (p >= limit) return null;
    if (utf8) {
      p += buf[p]! & 0x80 ? 2 : 1;
      let bytes = buf[p]!;
      if (bytes & 0x80) {
        bytes = ((bytes & 0x7f) << 8) | buf[p + 1]!;
        p += 2;
      } else p += 1;
      if (p + bytes > limit) return null;
      spend(bytes);
      return buf.toString('utf8', p, p + bytes);
    }
    let len = buf.readUInt16LE(p);
    p += 2;
    if (len & 0x8000) {
      len = ((len & 0x7fff) << 16) | buf.readUInt16LE(p);
      p += 2;
    }
    if (p + len * 2 > limit) return null;
    spend(len * 2);
    return buf.toString('utf16le', p, p + len * 2);
  };
}

export function parseManifestIdentity(buf: Buffer): ManifestIdentity | null {
  try {
    if (buf.length < 8 || buf.readUInt16LE(0) !== RES_XML) return null;
    let pos = buf.readUInt16LE(2);
    let pool: Pool | null = null;
    while (pos + 8 <= buf.length) {
      const type = buf.readUInt16LE(pos);
      const size = buf.readUInt32LE(pos + 4);
      if (size < 8 || pos + size > buf.length) return null;
      if (type === STRING_POOL) pool = readPool(buf, pos, size);
      if (type === START_ELEMENT) {
        if (!pool || size < 36) return null;
        const name = pool(buf.readInt32LE(pos + 20));
        if (name !== 'manifest') return null;
        const attrStart = buf.readUInt16LE(pos + 24);
        const attrSize = buf.readUInt16LE(pos + 26);
        const attrCount = buf.readUInt16LE(pos + 28);
        if (attrSize < 20) return null;
        let packageName: string | null = null;
        let versionCode: number | null = null;
        for (let i = 0; i < attrCount; i += 1) {
          const a = pos + 16 + attrStart + i * attrSize;
          if (a + 20 > pos + size) return null;
          const attr = pool(buf.readInt32LE(a + 4));
          const dataType = buf[a + 15];
          const data = buf.readUInt32LE(a + 16);
          if (attr === 'package' && dataType === TYPE_STRING) packageName = pool(data);
          // versionCode must be in the android namespace: a look-alike attribute without it is not the version.
          if (
            attr === 'versionCode' &&
            pool(buf.readInt32LE(a)) === ANDROID_NS &&
            (dataType === TYPE_INT_DEC || dataType === TYPE_INT_HEX)
          ) {
            versionCode = data;
          }
        }
        return packageName !== null && packageName !== '' && versionCode !== null
          ? { packageName, versionCode }
          : null;
      }
      pos += size;
    }
    return null;
  } catch {
    return null;
  }
}
