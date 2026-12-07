// @vitest-environment node
import { parseLocaleFolder } from '@medtablo/shared';
import { describe, expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import { readLocaleZip } from './localeZip.js';

const APPLE_DOUBLE = Uint8Array.from([0xff, 0xfe, 0xc0, 0x80, 0x00, 0x05, 0x16, 0x07]);
const DS_STORE = Uint8Array.from([0x00, 0x00, 0x00, 0x01, 0x42, 0x75, 0x64, 0x31, 0xff, 0xff]);
const blob = (files: Record<string, Uint8Array>) => new Blob([zipSync(files) as BlobPart]);
const json = (o: unknown) => strToU8(JSON.stringify(o));

describe('readLocaleZip: only known files are decoded', () => {
  const finder = () => ({
    'locales/fx/board.json': json({ doctor: 'Arzt', cab: 'Raum' }),
    'locales/fx/language.json': json({ name: 'Fx' }),
    '__MACOSX/locales/fx/._board.json': APPLE_DOUBLE,
    '__MACOSX/locales/fx/._language.json': APPLE_DOUBLE,
    '.DS_Store': DS_STORE,
  });

  it('a Finder zip with binary AppleDouble and .DS_Store entries is accepted, they are only ignored', async () => {
    const r = await readLocaleZip(blob(finder()));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.problems).toEqual([]);
    const parsed = parseLocaleFolder(r.files);
    expect(parsed.errors).toEqual([]);
    expect(parsed.code).toBe('fx');
    expect(Object.keys(parsed.strings)).toEqual(['doctor', 'cab']);
    expect(parsed.ignored.map((i) => i.reason)).toEqual([
      'unknown_file',
      'unknown_file',
      'unknown_file',
    ]);
  });

  it('a known file with invalid UTF-8 is still an error', async () => {
    const r = await readLocaleZip(
      blob({ ...finder(), 'locales/fx/system.json': Uint8Array.from([0x7b, 0xff, 0xfe, 0x7d]) }),
    );
    expect(r.ok && r.problems).toEqual([{ file: 'locales/fx/system.json', reason: 'not_json' }]);
  });

  it('invalid UTF-8 in language.json is an error too', async () => {
    const r = await readLocaleZip(blob({ 'fx/language.json': Uint8Array.from([0xc0, 0x80]) }));
    expect(r.ok && r.problems).toHaveLength(1);
  });
});
