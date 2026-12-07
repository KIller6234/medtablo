import { IMPORT_LIMITS } from '@medtablo/shared';
import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { guardZip } from './zip-guard.js';

const zip = (files: Record<string, string | Uint8Array>) =>
  zipSync(
    Object.fromEntries(
      Object.entries(files).map(([k, v]) => [k, typeof v === 'string' ? strToU8(v) : v]),
    ),
  );

describe('guardZip (the Excel wrapper of the generic zip guard)', () => {
  it('accepts a minimal workbook', () => {
    expect(guardZip(zip({ 'xl/workbook.xml': '<workbook/>', '[Content_Types].xml': '<x/>' }))).toBe(
      'ok',
    );
  });

  it('a zip without xl/workbook.xml is not an xlsx', () => {
    expect(guardZip(zip({ 'readme.txt': 'hi' }))).toBe('not_xlsx');
  });

  it('something that is no zip at all is not an xlsx', () => {
    expect(guardZip(strToU8('plain text, not a zip file at all, no'))).toBe('not_xlsx');
  });

  it('a zip bomb is unsafe', () => {
    const bomb = zip({
      'xl/workbook.xml': '<workbook/>',
      'xl/sheet.xml': new Uint8Array(IMPORT_LIMITS.zipRatioFromBytes * 2),
    });
    expect(guardZip(bomb)).toBe('zip_unsafe');
  });

  it('too many entries are unsafe', () => {
    const many = Object.fromEntries(
      Array.from({ length: IMPORT_LIMITS.zipEntries + 1 }, (_, i) => [`f${i}.xml`, '<x/>']),
    );
    expect(guardZip(zip({ 'xl/workbook.xml': '<x/>', ...many }))).toBe('zip_unsafe');
  });

  it('a duplicate entry name is unsafe', () => {
    const z = Uint8Array.from(zip({ 'xl/workbook.xml': '<x/>', 'xl/workbook.xmm': '<x/>' }));
    const dv = new DataView(z.buffer);
    let eocd = z.length - 22;
    while (dv.getUint32(eocd, true) !== 0x06054b50) eocd--;
    let pos = dv.getUint32(eocd + 16, true);
    pos += 46 + dv.getUint16(pos + 28, true) + dv.getUint16(pos + 30, true); // second record
    z.set(strToU8('xl/workbook.xml'), pos + 46);
    expect(guardZip(z)).toBe('zip_unsafe');
  });
});
