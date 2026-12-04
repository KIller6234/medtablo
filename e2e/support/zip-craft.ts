// Hand-made zip archives for hostile-input tests: every field the real zip writers refuse to lie
// about (names, declared sizes, duplicate entries, a broken central directory) is under control.
import { crc32, deflateRawSync } from 'node:zlib';

export interface CraftEntry {
  name: string;
  /** Real content (deflated or stored by `method`). Ignored when `packed` is given. */
  data?: Buffer;
  /** Raw bytes of the stream as stored in the archive (e.g. a deflate stream of 100 MB of zeros). */
  packed?: Buffer;
  method?: 0 | 8;
  /** Size written in BOTH headers; defaults to the real size of `data`. */
  declaredSize?: number;
  /** Write general-purpose bit 11 (UTF-8 names). */
  utf8?: boolean;
}

export interface CraftOptions {
  /** Break the signature of the first central directory record. */
  corruptCentralDirectory?: boolean;
  /** Cut the archive (the end of central directory record is lost). */
  truncateTo?: number;
}

export function craftZip(entries: CraftEntry[], options: CraftOptions = {}): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, e.utf8 ? 'utf8' : 'latin1');
    const method = e.method ?? 8;
    const raw = e.data ?? Buffer.alloc(0);
    const packed = e.packed ?? (method === 8 ? deflateRawSync(raw) : raw);
    const size = e.declaredSize ?? raw.length;
    const crc = e.data ? crc32(e.data) : 0;
    const flags = e.utf8 ? 0x0800 : 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc >>> 0, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, packed);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc >>> 0, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + packed.length;
  }
  const cd = Buffer.concat(centrals);
  if (options.corruptCentralDirectory && cd.length > 4) cd.writeUInt32LE(0xdeadbeef, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  const all = Buffer.concat([...locals, cd, eocd]);
  return options.truncateTo !== undefined ? all.subarray(0, options.truncateTo) : all;
}

/** A deflate stream that inflates to `bytes` zero bytes (about 1 KB per MiB). */
export function zerosDeflate(bytes: number): Buffer {
  return deflateRawSync(Buffer.alloc(bytes), { level: 9 });
}
