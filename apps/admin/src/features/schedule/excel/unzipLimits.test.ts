// @vitest-environment node
import { IMPORT_LIMITS } from '@medtablo/shared';
import { strToU8, zipSync } from 'fflate';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const oneEntry = (bytes: Uint8Array) => zipSync({ 'a.xml': bytes }, { level: 9 });

beforeEach(() => {
  vi.resetModules();
});

describe('limits of the fflate alias (fail closed, registered by the Excel side)', () => {
  it('without setUnzipLimits every archive is refused: nothing is read without limits', async () => {
    const mod = await import('../../../lib/zip/fflate-sync.js');
    const err = await new Promise<unknown>((resolve) =>
      mod.unzip(oneEntry(strToU8('<a/>')), (e) => resolve(e)),
    );
    expect(err).toBeInstanceOf(mod.ZipLimitError);
    expect((err as InstanceType<typeof mod.ZipLimitError>).reason).toBe('too_many_entries');
  });

  it('importing readSheet registers the Excel limits (the same archive is then read)', async () => {
    const mod = await import('../../../lib/zip/fflate-sync.js');
    await import('./readSheet.js');
    const ok = await new Promise<unknown>((resolve) =>
      mod.unzip(oneEntry(strToU8('<a/>')), (e, data) => resolve(e ?? data)),
    );
    expect(ok).toHaveProperty('a.xml');
    const big = oneEntry(new Uint8Array(IMPORT_LIMITS.zipEntryBytes + 1));
    const err = await new Promise<unknown>((resolve) => mod.unzip(big, (e) => resolve(e)));
    expect(err).toBeInstanceOf(mod.ZipLimitError);
    expect((err as InstanceType<typeof mod.ZipLimitError>).reason).toBe('entry_too_big');
  });

  it('readScheduleFile turns an entry of zipEntryBytes + 1 into zip_unsafe', async () => {
    const { readScheduleFile } = await import('./readSheet.js');
    const z = zipSync({
      'xl/workbook.xml': strToU8('<workbook/>'),
      'xl/big.xml': new Uint8Array(IMPORT_LIMITS.zipEntryBytes + 1),
    });
    const r = await readScheduleFile(new File([z as BlobPart], 'x.xlsx'));
    expect(r.ok === false && r.error.code).toBe('zip_unsafe');
  });
});
