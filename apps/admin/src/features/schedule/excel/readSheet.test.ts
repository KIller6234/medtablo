// @vitest-environment node
import { readFileSync } from 'node:fs';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import { IMPORT_LIMITS } from '@medtablo/shared';
import { HEAD, makeXlsx } from './fixtures.js';
import { createEntryLimiter, unzip, ZipLimitError } from '../../../lib/zip/fflate-sync.js';
import { readScheduleFile } from './readSheet.js';
import { EXCEL_LIMITS, guardZip } from './zip-guard.js';

const TEMPLATE = new URL('../../../../../../reference/schedule-template.xlsx', import.meta.url);
const asFile = (bytes: Uint8Array, name = 'розклад.xlsx') => new File([bytes as BlobPart], name);
const codeOf = async (file: File) => {
  const r = await readScheduleFile(file);
  return r.ok ? 'ok' : r.error.code;
};

describe('the customer template (reference/schedule-template.xlsx)', () => {
  it('reads 13 doctors quickly even though the sheet declares a million rows', async () => {
    const bytes = readFileSync(TEMPLATE);
    const started = performance.now();
    const r = await readScheduleFile(asFile(new Uint8Array(bytes)));
    expect(performance.now() - started).toBeLessThan(2000);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.result.errors).toEqual([]);
    expect(r.result.rows).toHaveLength(13);
    const names = r.result.rows.map((x) => x.name);
    expect(names).toContain('Уварова Оксана Алексеевна');
    const specs = new Set(r.result.rows.map((x) => x.spec));
    expect(specs).toContain('Хирург-ортопед');
    expect(specs).toContain('Зав. отделением');
    expect(specs).toContain('Оторино-ларинголог');
    const cabs = r.result.rows.map((x) => x.cabinet);
    expect(cabs).toContain('28');
    expect(cabs).toContain('28 а');
    for (const row of r.result.rows) {
      expect(row.hours).toEqual(['', '', '', '', '']);
      expect(row.note).toBe('');
      expect(row.floor).toBeNull();
      expect(row.isOff).toBeNull();
    }
  });
});

describe('generated files', () => {
  it('reads a Ukrainian-header file, numbers and plain text', async () => {
    const bytes = makeXlsx([
      HEAD,
      ['Терапевт', 'Іваненко І. І.', 5, '8:00 - 14:00', null, null, null, null, 'Каб. 5'],
    ]);
    const r = await readScheduleFile(asFile(bytes));
    expect(r.ok && r.result.rows).toEqual([
      {
        row: 2,
        spec: 'Терапевт',
        name: 'Іваненко І. І.',
        cabinet: '5',
        floor: null,
        hours: ['8:00 - 14:00', '', '', '', ''],
        note: 'Каб. 5',
        isOff: null,
      },
    ]);
  });

  it('reads only the first sheet', async () => {
    const r = await readScheduleFile(asFile(makeXlsx([HEAD, ['Т', 'А Б В', '1']])));
    expect(r.ok && r.result.rows).toHaveLength(1);
  });
});

describe('hostile files', () => {
  it.each([
    ['not a zip (text)', () => strToU8('hello, this is not a spreadsheet'), 'not_xlsx'],
    ['empty file', () => new Uint8Array(0), 'file_empty'],
    ['csv content', () => strToU8('Лікар;ПІБ;№ каб.\nТерапевт;А Б В;1\n'), 'not_xlsx'],
    [
      'old .xls header (OLE)',
      () => new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]),
      'not_xlsx',
    ],
    ['PK magic but truncated', () => new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]), 'not_xlsx'],
    ['zip without a workbook', () => zipSync({ 'a.txt': strToU8('x') }), 'not_xlsx'],
  ])('%s -> %s, no crash', async (_n, make, code) => {
    expect(await codeOf(asFile(make()))).toBe(code);
  });

  it('rejects a file above 2 MiB before reading it', async () => {
    const big = {
      name: 'big.xlsx',
      size: IMPORT_LIMITS.fileBytes + 1,
      arrayBuffer: () => {
        throw new Error('must not be read');
      },
    } as unknown as File;
    const r = await readScheduleFile(big);
    expect(r.ok === false && r.error.code).toBe('file_too_large');
  });

  it('rejects the wrong extension (.xls, .csv, .xlsm renamed is judged by content)', async () => {
    const bytes = makeXlsx([HEAD, ['Т', 'А Б В', '1']]);
    expect(await codeOf(asFile(bytes, 'a.xls'))).toBe('wrong_extension');
    expect(await codeOf(asFile(bytes, 'a.csv'))).toBe('wrong_extension');
    expect(await codeOf(asFile(bytes, 'a'))).toBe('wrong_extension');
    expect(await codeOf(asFile(bytes, 'A.XLSX'))).toBe('ok');
  });

  it('zip bomb: declared / real huge entry is rejected by the guard without inflating', async () => {
    const zeros = new Uint8Array(60 * 1024 * 1024);
    const bomb = zipSync(
      { 'xl/worksheets/sheet1.xml': zeros, '[Content_Types].xml': strToU8('<x/>') },
      { level: 9 },
    );
    expect(bomb.length).toBeLessThan(IMPORT_LIMITS.fileBytes);
    const started = performance.now();
    expect(await codeOf(asFile(bomb))).toBe('zip_unsafe');
    expect(performance.now() - started).toBeLessThan(1500);
  }, 30_000);

  it('zip bomb with a forged central directory size (1 GiB declared)', async () => {
    const real = zipSync({ 'xl/worksheets/sheet1.xml': strToU8('<x/>') });
    const forged = new Uint8Array(real);
    const dv = new DataView(forged.buffer);
    // central directory header: signature 0x02014b50, uncompressed size at +24
    for (let i = 0; i < forged.length - 4; i++) {
      if (dv.getUint32(i, true) === 0x02014b50) dv.setUint32(i + 24, 1024 ** 3, true);
    }
    expect(await codeOf(asFile(forged))).toBe('zip_unsafe');
  });

  it('too many zip entries', async () => {
    const files: Record<string, Uint8Array> = {};
    for (let i = 0; i < IMPORT_LIMITS.zipEntries + 5; i++) files[`f${i}.txt`] = strToU8('x');
    expect(await codeOf(asFile(zipSync(files)))).toBe('zip_unsafe');
  });

  it('a sheet with 6000 filled rows -> too_many_rows, not a freeze', async () => {
    const rows = [HEAD, ...Array.from({ length: 6000 }, (_v, i) => ['Т', `Л ${i}`, '1'])];
    const r = await readScheduleFile(asFile(makeXlsx(rows)));
    expect(r.ok && r.result.errors.map((e) => e.code)).toEqual(['too_many_rows']);
  }, 30_000);

  it('a cell with 1 MB of random text -> cell_too_long, fast', async () => {
    let x = 12345;
    const noise = Array.from({ length: 1_000_000 }, () => {
      x = (x * 1103515245 + 12345) % 2147483648;
      return String.fromCharCode(0x410 + (x % 32));
    }).join('');
    const started = performance.now();
    const r = await readScheduleFile(asFile(makeXlsx([HEAD, ['Т', noise, '1']])));
    expect(r.ok && r.result.errors.map((e) => e.code)).toEqual(['cell_too_long']);
    expect(performance.now() - started).toBeLessThan(3000);
  }, 30_000);

  it('a cell with 1 MB of repeated text is refused by the compression ratio limit', async () => {
    const r = await readScheduleFile(asFile(makeXlsx([HEAD, ['Т', 'А'.repeat(1_000_000), '1']])));
    expect(r.ok === false && r.error.code).toBe('zip_unsafe');
  }, 30_000);

  it('formulas and hyperlinks are never evaluated: only plain values are read', async () => {
    const sheet = `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetData>
      <row r="1"><c r="A1" t="inlineStr"><is><t>Лікар</t></is></c><c r="B1" t="inlineStr"><is><t>ПІБ</t></is></c></row>
      <row r="2"><c r="A2" t="inlineStr"><is><t>=cmd|' /C calc'!A0</t></is></c><c r="B2" t="str"><f>1+1</f><v>2</v></c></row>
      </sheetData><hyperlinks><hyperlink ref="A2" r:id="rId9"/></hyperlinks></worksheet>`;
    const r = await readScheduleFile(asFile(makeXlsx([], { sheetXml: sheet })));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // the formula cell is read as its cached value (text "2"), never recalculated; the "=cmd|..." text stays text
    expect(r.result.rows[0]).toMatchObject({ spec: "=cmd|' /C calc'!A0", name: '2' });
  });

  it('a date cell is an invalid_cell row error', async () => {
    const sheet = `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
      <row r="1"><c r="A1" t="inlineStr"><is><t>Лікар</t></is></c><c r="B1" t="inlineStr"><is><t>ПІБ</t></is></c></row>
      <row r="2"><c r="A2" t="inlineStr"><is><t>Т</t></is></c><c r="B2" t="b"><v>1</v></c></row>
      </sheetData></worksheet>`;
    const r = await readScheduleFile(asFile(makeXlsx([], { sheetXml: sheet })));
    expect(r.ok && r.result.errors.map((e) => e.code)).toEqual(['invalid_cell']);
  });

  it('bidi / zero-width text passes the reader as text (the server rejects it as field_invalid)', async () => {
    const r = await readScheduleFile(asFile(makeXlsx([HEAD, ['Т', 'А‮Б', '1']])));
    expect(r.ok && r.result.rows[0]?.name).toBe('А‮Б');
  });
});

const EOCD_SIG = 0x06054b50;
const eocdAt = (b: Uint8Array) => {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  for (let i = b.length - 22; i >= 0; i--) if (dv.getUint32(i, true) === EOCD_SIG) return i;
  throw new Error('no EOCD');
};
const withDv = (bytes: Uint8Array) => {
  const copy = new Uint8Array(bytes);
  return { copy, dv: new DataView(copy.buffer) };
};
const threeEntries = () =>
  makeXlsx([HEAD, ['Т', 'А Б В', '1']], {
    extraFiles: { 'xl/a.xml': strToU8('<a/>'), 'xl/b.xml': strToU8('<b/>') },
  });

describe('zip guard reads the directory like fflate does (review: bypass)', () => {
  it('a valid xlsx passes', () => {
    expect(guardZip(threeEntries())).toBe('ok');
  });

  it('PoC: entry count at EOCD+10 says 1, fflate reads EOCD+8 (many entries, 1.5 GB declared)', () => {
    const { copy, dv } = withDv(threeEntries());
    const eocd = eocdAt(copy);
    expect(dv.getUint16(eocd + 8, true)).toBeGreaterThan(3);
    dv.setUint16(eocd + 10, 1, true);
    // entries 2.. claim 1.5 GB
    let seen = 0;
    for (let i = 0; i < copy.length - 4; i++) {
      if (dv.getUint32(i, true) === 0x02014b50 && seen++ > 0) dv.setUint32(i + 24, 1.5e9, true);
    }
    expect(guardZip(copy)).toBe('zip_unsafe');
  });

  it('disagreeing counters are unsafe in the other direction too', () => {
    const { copy, dv } = withDv(threeEntries());
    dv.setUint16(eocdAt(copy) + 8, 1, true);
    expect(guardZip(copy)).toBe('zip_unsafe');
  });

  it('a zip64 locator before the EOCD is refused', () => {
    const base = threeEntries();
    const eocd = eocdAt(base);
    const out = new Uint8Array(base.length + 20);
    out.set(base.subarray(0, eocd), 0);
    new DataView(out.buffer).setUint32(eocd, 0x07064b50, true);
    out.set(base.subarray(eocd), eocd + 20);
    expect(guardZip(out)).toBe('zip_unsafe');
  });

  it('non-zero disk numbers are refused', () => {
    const { copy, dv } = withDv(threeEntries());
    dv.setUint16(eocdAt(copy) + 4, 1, true);
    expect(guardZip(copy)).toBe('zip_unsafe');
    const second = withDv(threeEntries());
    second.dv.setUint16(eocdAt(second.copy) + 6, 1, true);
    expect(guardZip(second.copy)).toBe('zip_unsafe');
  });

  it('a central directory that does not end at the EOCD is refused', () => {
    const { copy, dv } = withDv(threeEntries());
    const eocd = eocdAt(copy);
    dv.setUint32(eocd + 12, dv.getUint32(eocd + 12, true) - 1, true);
    expect(guardZip(copy)).toBe('zip_unsafe');
  });

  it('an entry above the per-entry limit, and an over-compressed one, are refused', () => {
    const big = zipSync(
      {
        'xl/workbook.xml': strToU8('<w/>'),
        'xl/x.xml': new Uint8Array(IMPORT_LIMITS.zipEntryBytes + 1),
      },
      { level: 9 },
    );
    expect(guardZip(big)).toBe('zip_unsafe');
    const ratio = zipSync(
      {
        'xl/workbook.xml': strToU8('<w/>'),
        'xl/x.xml': new Uint8Array(IMPORT_LIMITS.zipRatioFromBytes * 3),
      },
      { level: 9 },
    );
    expect(guardZip(ratio)).toBe('zip_unsafe');
  });
});

describe('inflate limits of the fflate alias (second line of defence)', () => {
  it('refuses an entry that declares more than the per-entry limit, before allocating it', async () => {
    const z = zipSync({ 'a.xml': new Uint8Array(IMPORT_LIMITS.zipEntryBytes + 1) }, { level: 9 });
    const err = await new Promise<unknown>((resolve) => unzip(z, (e) => resolve(e)));
    expect(err).toBeInstanceOf(ZipLimitError);
  });

  it('limiter: total, ratio and count', () => {
    const lim = createEntryLimiter(EXCEL_LIMITS);
    const e = IMPORT_LIMITS.zipEntryBytes;
    lim({ size: e, originalSize: e });
    lim({ size: e, originalSize: e });
    expect(() => lim({ size: e, originalSize: e })).toThrow(ZipLimitError);
    expect(() =>
      createEntryLimiter(EXCEL_LIMITS)({
        size: 100,
        originalSize: IMPORT_LIMITS.zipRatioFromBytes + 1e6,
      }),
    ).toThrow(ZipLimitError);
    const many = createEntryLimiter(EXCEL_LIMITS);
    for (let i = 0; i < IMPORT_LIMITS.zipEntries; i++) many({ size: 1, originalSize: 1 });
    expect(() => many({ size: 1, originalSize: 1 })).toThrow(ZipLimitError);
  });

  it('only entries the library wants are counted (images are skipped, not inflated)', async () => {
    const z = zipSync({
      'a.xml': strToU8('<a/>'),
      'img.png': new Uint8Array(IMPORT_LIMITS.zipEntryBytes + 1),
    });
    const files = await new Promise<Record<string, Uint8Array> | null>((resolve, reject) =>
      unzip(z, { filter: (f) => f.name.endsWith('.xml') }, (e, d) => (e ? reject(e) : resolve(d))),
    );
    expect(Object.keys(files!)).toEqual(['a.xml']);
  });
});

describe('big files under a CSP without worker-src (review: blob Workers)', () => {
  const realWorker = (globalThis as { Worker?: unknown }).Worker;
  afterEach(() => {
    (globalThis as { Worker?: unknown }).Worker = realWorker;
  });
  const forbidWorkers = () => {
    (globalThis as { Worker?: unknown }).Worker = class {
      constructor() {
        throw new Error('a Web Worker was created: blocked by the production CSP');
      }
    };
  };

  it("reads ~1900 doctors (a sheet entry above fflate's 512 KiB threshold) without a Worker", async () => {
    forbidWorkers();
    const rows: string[][] = [HEAD];
    for (let i = 0; i < 1900; i++) {
      const h = '08:00–14:00';
      rows.push([
        'Терапевт',
        `Лікар ${i} Іванович`,
        String(i),
        h,
        h,
        h,
        h,
        h,
        `Примітка ${'ж'.repeat(40)} ${i}`,
      ]);
    }
    const bytes = makeXlsx(rows);
    const biggest = Math.max(...Object.values(unzipSync(bytes)).map((u) => u.length));
    expect(biggest).toBeGreaterThan(512 * 1024);
    const r = await readScheduleFile(asFile(bytes));
    expect(r.ok && r.result.errors).toEqual([]);
    expect(r.ok && r.result.rows).toHaveLength(1900);
  });
});

describe('a huge sheet in a small file (review: 450k rows, 30 MiB, main thread)', () => {
  it('is refused by the guard without inflating (fast), not parsed', async () => {
    const block = Array.from(
      { length: 200 },
      (_v, i) => `<row r="${i + 1}"><c r="A${i + 1}"><v>${i}</v></c></row>`,
    ).join('');
    const parts: string[] = [];
    for (let i = 0; i < 3300; i++) parts.push(block);
    const sheet = `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${parts.join('')}</sheetData></worksheet>`;
    expect(sheet.length).toBeGreaterThan(25 * 1024 * 1024);
    const file = makeXlsx([], { sheetXml: sheet });
    expect(file.length).toBeLessThan(IMPORT_LIMITS.fileBytes);
    const started = performance.now();
    expect(await codeOf(asFile(file))).toBe('zip_unsafe');
    expect(performance.now() - started).toBeLessThan(1000);
  }, 60_000);

  it('worst case that passes the byte limits parses in well under 3 s', async () => {
    // ~2.9 MiB of near-empty rows: the most rows a sheet entry can hold under the limit.
    const row = (i: number) => `<row r="${i}"/>`;
    const parts: string[] = [];
    let len = 0;
    for (let i = 1; len < IMPORT_LIMITS.zipEntryBytes - 200_000; i++) {
      const r = row(i);
      parts.push(r);
      len += r.length;
    }
    const sheet = `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${parts.join('')}</sheetData></worksheet>`;
    const started = performance.now();
    const r = await readScheduleFile(asFile(makeXlsx([], { sheetXml: sheet })));
    expect(performance.now() - started).toBeLessThan(3000);
    expect(r.ok === false || r.result.errors.length > 0).toBe(true);
  }, 60_000);
});
