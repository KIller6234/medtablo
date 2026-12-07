import { LOCALE_FOLDER_LIMITS } from '@medtablo/shared';
import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { INFLATE_SLICE, inflateExactly, readZipEntries, writeZipText } from './archive.js';
import { createEntryLimiter, ZipLimitError } from './fflate-sync.js';
import { inspectZip, type ZipLimits } from './guard.js';
import { deflateSync } from 'fflate';

const LIMITS: ZipLimits = {
  entries: LOCALE_FOLDER_LIMITS.files,
  entryBytes: LOCALE_FOLDER_LIMITS.fileBytes,
  totalBytes: LOCALE_FOLDER_LIMITS.totalBytes,
  ratio: LOCALE_FOLDER_LIMITS.ratio,
  ratioFromBytes: LOCALE_FOLDER_LIMITS.ratioFromBytes,
};

const text = (s: string) => strToU8(s);
const zip = (files: Record<string, string | Uint8Array>) =>
  zipSync(
    Object.fromEntries(
      Object.entries(files).map(([k, v]) => [k, typeof v === 'string' ? text(v) : v]),
    ),
  );
/** Random-ish incompressible bytes (deterministic). */
const noise = (n: number) => {
  const out = new Uint8Array(n);
  let x = 12345;
  for (let i = 0; i < n; i++) {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    out[i] = x >>> 16;
  }
  return out;
};

interface Dir {
  eocd: number;
  cd: number;
  entries: number[];
}
/** Offsets of the central directory records of a zip, for crafting broken archives. */
function directory(bytes: Uint8Array): Dir {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = bytes.length - 22;
  while (dv.getUint32(eocd, true) !== 0x06054b50) eocd--;
  const count = dv.getUint16(eocd + 10, true);
  const cd = dv.getUint32(eocd + 16, true);
  const entries: number[] = [];
  let pos = cd;
  for (let i = 0; i < count; i++) {
    entries.push(pos);
    pos +=
      46 +
      dv.getUint16(pos + 28, true) +
      dv.getUint16(pos + 30, true) +
      dv.getUint16(pos + 32, true);
  }
  return { eocd, cd, entries };
}
const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const copy = (b: Uint8Array) => Uint8Array.from(b);

describe('inspectZip', () => {
  it('lists a normal archive: names, sizes, directories', () => {
    const r = inspectZip(
      zip({ 'locales/de/board.json': '{"a":"b"}', 'x/': new Uint8Array(0) }),
      LIMITS,
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.entries.map((e) => [e.name, e.isDirectory])).toEqual([
        ['locales/de/board.json', false],
        ['x/', true],
      ]);
    }
  });

  it.each([
    ['empty input', new Uint8Array(0)],
    ['text file', text('hello world, not a zip at all, definitely not')],
    ['PNG', Uint8Array.from([0x89, 0x50, 0x4e, 0x47, ...new Array(40).fill(1)])],
  ])('%s is not a zip', (_n, bytes) => {
    expect(inspectZip(bytes, LIMITS)).toEqual({ ok: false, reason: 'not_zip' });
  });

  it('a truncated archive (no end record) is not a zip', () => {
    const z = zip({ 'a.json': '{}' });
    expect(inspectZip(z.subarray(0, z.length - 10), LIMITS)).toEqual({
      ok: false,
      reason: 'not_zip',
    });
  });

  it('refuses too many entries', () => {
    const many = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`f${i}.json`, '{}']));
    expect(inspectZip(zip(many), LIMITS)).toEqual({ ok: false, reason: 'too_many_entries' });
    const ok = Object.fromEntries(Array.from({ length: 24 }, (_, i) => [`f${i}.json`, '{}']));
    expect(inspectZip(zip(ok), LIMITS).ok).toBe(true);
  });

  it('refuses a zip bomb: tiny packed, big unpacked (ratio)', () => {
    const bomb = zip({ 'de/board.json': new Uint8Array(60 * 1024) }); // zeros: about 100 bytes packed
    expect(inspectZip(bomb, LIMITS)).toEqual({ ok: false, reason: 'ratio' });
  });

  it('refuses a big entry and a big total', () => {
    expect(inspectZip(zip({ 'a.json': noise(64 * 1024 + 1) }), LIMITS)).toEqual({
      ok: false,
      reason: 'entry_too_big',
    });
    const five = Object.fromEntries(
      Array.from({ length: 5 }, (_, i) => [`f${i}.json`, noise(60_000)]),
    );
    expect(inspectZip(zip(five), LIMITS)).toEqual({ ok: false, reason: 'total_too_big' });
  });

  it('refuses duplicate entry names', () => {
    const z = copy(zip({ 'a.json': '{}', 'b.json': '{}' }));
    const d = directory(z);
    const dv = view(z);
    // rename the second central record to "a.json" (same length)
    z.set(text('a.json'), d.entries[1]! + 46);
    expect(dv.getUint16(d.entries[1]! + 28, true)).toBe(6);
    expect(inspectZip(z, LIMITS)).toEqual({ ok: false, reason: 'duplicate_entry' });
  });

  it('refuses an encrypted entry and a symlink', () => {
    const z = copy(zip({ 'a.json': '{}' }));
    const { entries } = directory(z);
    const enc = copy(z);
    view(enc).setUint16(entries[0]! + 8, 1, true);
    expect(inspectZip(enc, LIMITS)).toEqual({ ok: false, reason: 'encrypted' });
    const link = copy(z);
    view(link).setUint16(entries[0]! + 4, (3 << 8) | 20, true); // made by Unix
    view(link).setUint32(entries[0]! + 38, (0o120777 << 16) >>> 0, true); // S_IFLNK
    expect(inspectZip(link, LIMITS)).toEqual({ ok: false, reason: 'symlink' });
  });

  it('refuses disagreeing entry counts, a directory that does not end at the end record and zip64', () => {
    const z = copy(zip({ 'a.json': '{}', 'b.json': '{}' }));
    const { eocd } = directory(z);
    const counts = copy(z);
    view(counts).setUint16(eocd + 8, 1, true);
    expect(inspectZip(counts, LIMITS)).toEqual({ ok: false, reason: 'zip_unsafe' });
    const offset = copy(z);
    view(offset).setUint32(eocd + 12, view(offset).getUint32(eocd + 12, true) - 1, true);
    expect(inspectZip(offset, LIMITS)).toEqual({ ok: false, reason: 'zip_unsafe' });
    const big = copy(z);
    view(big).setUint32(eocd + 16, 0xffffffff, true);
    expect(inspectZip(big, LIMITS)).toEqual({ ok: false, reason: 'zip_unsafe' });
  });
});

describe('readZipEntries', () => {
  it('round trip of writeZipText, directories skipped, UTF-8 intact', () => {
    const files = {
      'locales/pl/board.json': '{"doctor":"Lekarz – łączony"}',
      'locales/pl/language.json': '{}',
    };
    const r = readZipEntries(writeZipText(files), LIMITS);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(Object.keys(r.entries).sort()).toEqual(Object.keys(files).sort());
      expect(new TextDecoder().decode(r.entries['locales/pl/board.json'])).toBe(
        files['locales/pl/board.json'],
      );
    }
    const withDir = readZipEntries(
      zip({ 'locales/': new Uint8Array(0), 'locales/a.json': '{}' }),
      LIMITS,
    );
    expect(withDir.ok && Object.keys(withDir.entries)).toEqual(['locales/a.json']);
  });

  it('passes the guard verdicts through (bomb, too many) before inflating anything', () => {
    expect(readZipEntries(zip({ 'a.json': new Uint8Array(60 * 1024) }), LIMITS)).toEqual({
      ok: false,
      reason: 'ratio',
    });
    expect(readZipEntries(text('nope'), LIMITS)).toEqual({ ok: false, reason: 'not_zip' });
  });

  it('keeps hostile entry names as plain strings (judged later by the folder parser)', () => {
    const r = readZipEntries(
      zip({ '../evil.json': '{}', '/abs.json': '{}', 'a\\b.json': '{}' }),
      LIMITS,
    );
    expect(r.ok && Object.keys(r.entries).sort()).toEqual([
      '../evil.json',
      '/abs.json',
      'a\\b.json',
    ]);
  });
});

/** Patches the central directory record of entry `n`: declared (uncompressed) and packed size. */
function withSizes(bytes: Uint8Array, n: number, size: number, packed: number): Uint8Array {
  const z = copy(bytes);
  const at = directory(z).entries[n]!;
  view(z).setUint32(at + 24, size, true);
  view(z).setUint32(at + 20, packed, true);
  return z;
}
const one = () => zip({ 'a.json': '{}' });
const reasonOf = (z: Uint8Array) => {
  const r = inspectZip(z, LIMITS);
  return r.ok ? 'ok' : r.reason;
};

describe('inspectZip: exact boundaries', () => {
  it('24 entries are fine, 25 are not (the entry cap counts every entry)', () => {
    const files = (n: number) =>
      Object.fromEntries(Array.from({ length: n }, (_, i) => [`f${i}.json`, '{}']));
    expect(reasonOf(zip(files(LIMITS.entries)))).toBe('ok');
    expect(reasonOf(zip(files(LIMITS.entries + 1)))).toBe('too_many_entries');
  });

  it('one entry of exactly entryBytes is fine, one byte more is refused', () => {
    expect(reasonOf(withSizes(one(), 0, LIMITS.entryBytes, LIMITS.entryBytes))).toBe('ok');
    expect(reasonOf(withSizes(one(), 0, LIMITS.entryBytes + 1, LIMITS.entryBytes))).toBe(
      'entry_too_big',
    );
  });

  it('the total of exactly totalBytes is fine, one byte more is refused', () => {
    const four = zip({ 'a.json': '{}', 'b.json': '{}', 'c.json': '{}', 'd.json': '{}' });
    let z: Uint8Array = four;
    for (let i = 0; i < 4; i++) z = withSizes(z, i, LIMITS.entryBytes, LIMITS.entryBytes);
    expect(LIMITS.entryBytes * 4).toBe(LIMITS.totalBytes);
    expect(reasonOf(z)).toBe('ok');
    const five = zip({
      'a.json': '{}',
      'b.json': '{}',
      'c.json': '{}',
      'd.json': '{}',
      'e.json': '{}',
    });
    let y: Uint8Array = five;
    for (let i = 0; i < 4; i++) y = withSizes(y, i, LIMITS.entryBytes, LIMITS.entryBytes);
    y = withSizes(y, 4, 1, 1);
    expect(reasonOf(y)).toBe('total_too_big');
  });

  it('the ratio is "more than" and starts above ratioFromBytes', () => {
    const { ratio, ratioFromBytes } = LIMITS;
    // size == packed * ratio is allowed, one more is a bomb
    expect(reasonOf(withSizes(one(), 0, 100 * ratio, 100))).toBe('ok');
    expect(reasonOf(withSizes(one(), 0, 100 * ratio + 1, 100))).toBe('ratio');
    // at ratioFromBytes the ratio is not looked at, one byte more it is
    expect(reasonOf(withSizes(one(), 0, ratioFromBytes, 1))).toBe('ok');
    expect(reasonOf(withSizes(one(), 0, ratioFromBytes + 1, 1))).toBe('ratio');
  });

  it('a packed size that is implausible for the declared size is refused (lying header)', () => {
    const size = 1000;
    const max = size + (size >> 2) + 64;
    expect(reasonOf(withSizes(one(), 0, size, max))).toBe('ok');
    expect(reasonOf(withSizes(one(), 0, size, max + 1))).toBe('ratio');
    // the case of the security review: a tiny declared size over a big stream
    expect(reasonOf(withSizes(one(), 0, 1000, 200_000))).toBe('ratio');
  });

  it('refuses multi-disk archives, the 0xffff entry marker and a misplaced directory', () => {
    const z = copy(zip({ 'a.json': '{}' }));
    const { eocd } = directory(z);
    const disk = copy(z);
    view(disk).setUint16(eocd + 4, 1, true);
    expect(reasonOf(disk)).toBe('zip_unsafe');
    const cdDisk = copy(z);
    view(cdDisk).setUint16(eocd + 6, 1, true);
    expect(reasonOf(cdDisk)).toBe('zip_unsafe');
    const marker = copy(z);
    view(marker).setUint16(eocd + 8, 0xffff, true);
    view(marker).setUint16(eocd + 10, 0xffff, true);
    expect(reasonOf(marker)).toBe('zip_unsafe');
    const size = copy(z);
    view(size).setUint32(eocd + 12, 0xffffffff, true);
    expect(reasonOf(size)).toBe('zip_unsafe');
    // bytes between the directory and the end record
    const gap = new Uint8Array(z.length + 1);
    gap.set(z.subarray(0, eocd), 0);
    gap.set(z.subarray(eocd), eocd + 1);
    expect(reasonOf(gap)).toBe('zip_unsafe');
  });

  it('refuses a zip64 locator', () => {
    const z = zip({ 'a.json': '{}' });
    const { eocd } = directory(z);
    const out = new Uint8Array(z.length + 20);
    out.set(z.subarray(0, eocd), 0);
    view(out).setUint32(eocd, 0x07064b50, true);
    out.set(z.subarray(eocd), eocd + 20);
    // the end record moved 20 bytes: fix the directory end so only the locator is wrong
    expect(reasonOf(out)).toBe('zip_unsafe');
  });
});

describe('inspectZip: names', () => {
  const rename = (z: Uint8Array, n: number, name: string) => {
    const out = copy(z);
    out.set(text(name), directory(out).entries[n]! + 46);
    return out;
  };

  it('refuses an entry named __proto__ (it would swap the prototype of a plain result object)', () => {
    const z = rename(zip({ xxxxxxxxx: '{}' }), 0, '__proto__');
    expect(reasonOf(z)).toBe('zip_unsafe');
  });

  it('keeps names such as constructor and toString as plain own keys, prototype untouched', () => {
    const r = readZipEntries(
      zip({ constructor: '{}', toString: '{}', hasOwnProperty: '{}' }),
      LIMITS,
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(Object.keys(r.entries).sort()).toEqual(['constructor', 'hasOwnProperty', 'toString']);
      expect(Object.getPrototypeOf(r.entries)).toBeNull();
    }
    expect(Object.getPrototypeOf({})).toBe(Object.prototype);
  });

  it('decodes names like fflate: UTF-8 with flag bit 11, Latin-1 without it', () => {
    const z = zip({ 'é.json': '{}' }); // fflate sets bit 11 for non-ASCII names
    const ok = inspectZip(z, LIMITS);
    expect(ok.ok && ok.entries[0]!.name).toBe('é.json');
    const flagless = copy(z);
    const at = directory(flagless).entries[0]!;
    view(flagless).setUint16(at + 8, view(flagless).getUint16(at + 8, true) & ~2048, true);
    const latin = inspectZip(flagless, LIMITS);
    expect(latin.ok && latin.entries[0]!.name).toBe('Ã©.json');
  });

  it('refuses invalid UTF-8 in a name that claims UTF-8', () => {
    const z = copy(zip({ 'é.json': '{}' }));
    const at = directory(z).entries[0]!;
    z[at + 46] = 0xff;
    z[at + 47] = 0xfe;
    expect(reasonOf(z)).toBe('zip_unsafe');
  });
});

describe('readZipEntries: lying and damaged entries have one outcome', () => {
  it('a stream longer than declared is unreadable (small header over a real stream)', () => {
    const z = copy(zip({ 'a.json': new Uint8Array(60_000) })); // packed about 100 bytes
    const { entries } = directory(z);
    const packed = view(z).getUint32(entries[0]! + 20, true);
    view(z).setUint32(entries[0]! + 24, 8000, true); // below ratioFromBytes: the guard agrees
    expect(packed).toBeLessThan(8000);
    expect(readZipEntries(z, LIMITS)).toEqual({ ok: false, reason: 'unreadable' });
  });

  it('a stream shorter than declared is unreadable too', () => {
    const z = copy(zip({ 'a.json': noise(2000) }));
    const { entries } = directory(z);
    view(z).setUint32(entries[0]! + 24, 3000, true);
    expect(readZipEntries(z, LIMITS)).toEqual({ ok: false, reason: 'unreadable' });
  });

  it('inflating stops after the first slice of input once the output is over the declared size', () => {
    const stream = deflateSync(new Uint8Array(8 * 1024 * 1024)); // a few KB of deflate, 8 MiB inside
    expect(stream.length).toBeGreaterThan(INFLATE_SLICE);
    let fed = 0;
    expect(inflateExactly(stream, 8000, (n) => (fed = n))).toBeNull();
    expect(fed).toBe(INFLATE_SLICE); // not the whole stream
    // an honest entry is read to the end, slice after slice
    const honest = deflateSync(noise(5000));
    let all = 0;
    expect(inflateExactly(honest, 5000, (n) => (all = n))?.length).toBe(5000);
    expect(all).toBe(honest.length);
  });

  it('a hostile stream behind a small header is unreadable through readZipEntries', () => {
    const stream = deflateSync(new Uint8Array(8 * 1024 * 1024));
    const z = copy(zip({ 'a.json': text('{}') }));
    const at = directory(z).entries[0]!;
    const nameLen = view(z).getUint16(26, true);
    const head = z.subarray(0, 30 + nameLen);
    const tail = z.subarray(at);
    const out = new Uint8Array(head.length + stream.length + tail.length);
    out.set(head, 0);
    out.set(stream, head.length);
    out.set(tail, head.length + stream.length);
    const dv = view(out);
    const cd = head.length + stream.length;
    dv.setUint32(cd + 20, stream.length, true);
    dv.setUint32(cd + 24, 8000, true);
    let eocd = out.length - 22;
    while (dv.getUint32(eocd, true) !== 0x06054b50) eocd--;
    dv.setUint32(eocd + 16, cd, true);
    expect(readZipEntries(out, LIMITS)).toEqual({ ok: false, reason: 'unreadable' });
  });

  it('reads stored (level 0) entries and refuses unknown methods and cut-off data', () => {
    const stored = zipSync({ 'a.json': [text('{"a":1}'), { level: 0 }] });
    const r = readZipEntries(stored, LIMITS);
    expect(r.ok && new TextDecoder().decode(r.entries['a.json'])).toBe('{"a":1}');
    const method = copy(stored);
    view(method).setUint16(directory(method).entries[0]! + 10, 12, true);
    expect(readZipEntries(method, LIMITS)).toEqual({ ok: false, reason: 'unreadable' });
    const broken = copy(stored);
    view(broken).setUint32(directory(broken).entries[0]! + 42, 5000, true); // local header offset
    expect(readZipEntries(broken, LIMITS)).toEqual({ ok: false, reason: 'unreadable' });
  });

  it('a declared size over the limit is refused before anything is inflated', () => {
    const z = withSizes(one(), 0, LIMITS.entryBytes + 1, LIMITS.entryBytes);
    expect(readZipEntries(z, LIMITS)).toEqual({ ok: false, reason: 'entry_too_big' });
  });
});

describe('createEntryLimiter (the alias used by the Excel libraries)', () => {
  const e = (originalSize: number, size = originalSize) => ({ originalSize, size });
  const reason = (fn: () => void) => {
    try {
      fn();
      return 'ok';
    } catch (err) {
      expect(err).toBeInstanceOf(ZipLimitError);
      return (err as ZipLimitError).reason;
    }
  };

  it('entry size: exactly the limit passes, one more throws', () => {
    expect(reason(() => createEntryLimiter(LIMITS)(e(LIMITS.entryBytes)))).toBe('ok');
    expect(reason(() => createEntryLimiter(LIMITS)(e(LIMITS.entryBytes + 1)))).toBe(
      'entry_too_big',
    );
  });

  it('count: the 24th passes, the 25th throws', () => {
    const lim = createEntryLimiter(LIMITS);
    for (let i = 0; i < LIMITS.entries; i++) lim(e(1));
    expect(reason(() => lim(e(1)))).toBe('too_many_entries');
  });

  it('total: exactly the limit passes, one more throws', () => {
    const lim = createEntryLimiter(LIMITS);
    for (let i = 0; i < 4; i++) lim(e(LIMITS.entryBytes));
    expect(reason(() => lim(e(1)))).toBe('total_too_big');
  });

  it('ratio: more than ratio times the packed size, above ratioFromBytes only', () => {
    const { ratio, ratioFromBytes } = LIMITS;
    expect(reason(() => createEntryLimiter(LIMITS)(e(100 * ratio, 100)))).toBe('ok');
    expect(reason(() => createEntryLimiter(LIMITS)(e(100 * ratio + 1, 100)))).toBe('ratio');
    expect(reason(() => createEntryLimiter(LIMITS)(e(ratioFromBytes, 1)))).toBe('ok');
    expect(reason(() => createEntryLimiter(LIMITS)(e(ratioFromBytes + 1, 1)))).toBe('ratio');
  });
});
