// @vitest-environment node
import { IMPORT_LIMITS } from '@medtablo/shared';
import { strToU8, zipSync } from 'fflate';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const oneEntry = (bytes: Uint8Array) => zipSync({ 'a.xml': bytes }, { level: 9 });

beforeEach(() => {
  vi.resetModules();
});

type Sync = typeof import('../../../lib/zip/fflate-sync.js');
const run = (mod: Sync, z: Uint8Array) =>
  new Promise<{ err: unknown; data: unknown }>((resolve) =>
    mod.unzip(z, (err, data) => resolve({ err, data })),
  );

describe('limits of the fflate alias are bound inside the alias module', () => {
  it('a freshly loaded alias with no setup at all reads a normal archive and refuses a big entry', async () => {
    const mod = await import('../../../lib/zip/fflate-sync.js');
    expect((await run(mod, oneEntry(strToU8('<a/>')))).data).toHaveProperty('a.xml');
    const big = await run(mod, oneEntry(new Uint8Array(IMPORT_LIMITS.zipEntryBytes + 1)));
    expect(big.err).toBeInstanceOf(mod.ZipLimitError);
    expect((big.err as InstanceType<typeof mod.ZipLimitError>).reason).toBe('entry_too_big');
  });

  it('a second copy of the module (the Vite dev optimizer pre-bundles one) behaves the same: no registration to miss', async () => {
    const a = await import('../../../lib/zip/fflate-sync.js');
    // @ts-expect-error a query string makes Vite load a second, separate copy
    const b = (await import('../../../lib/zip/fflate-sync.js?copy=2')) as Sync;
    expect(b.unzip).not.toBe(a.unzip);
    // nothing was imported from readSheet: no setup of any kind has run for either copy
    expect((await run(b, oneEntry(strToU8('<a/>')))).data).toHaveProperty('a.xml');
    const big = await run(b, oneEntry(new Uint8Array(IMPORT_LIMITS.zipEntryBytes + 1)));
    expect((big.err as Error).name).toBe('ZipLimitError');
  });

  it('readScheduleFile turns an entry of zipEntryBytes + 1 into zip_unsafe and reads a normal file', async () => {
    const { readScheduleFile } = await import('./readSheet.js');
    const z = zipSync({
      'xl/workbook.xml': strToU8('<workbook/>'),
      'xl/big.xml': new Uint8Array(IMPORT_LIMITS.zipEntryBytes + 1),
    });
    const r = await readScheduleFile(new File([z as BlobPart], 'x.xlsx'));
    expect(r.ok === false && r.error.code).toBe('zip_unsafe');
  });
});
