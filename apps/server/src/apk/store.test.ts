import { mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApkStore } from './store.js';

let dir = '';
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'apk-store-'));
});
afterAll(async () => rm(dir, { recursive: true, force: true }));

describe('receive', () => {
  it('counts size and sha256 while writing', async () => {
    const store = createApkStore(dir);
    const file = await store.receive(Readable.from([Buffer.from('ab'), Buffer.from('cd')]), 100);
    expect(file.sizeBytes).toBe(4);
    expect(file.sha256).toBe('88d4266fd4e6338d13b845fcf289579d209c897823b9217da3e161936f031589');
    await store.discard(file);
  });

  it('refuses beyond the limit and leaves no temp file', async () => {
    const store = createApkStore(dir);
    await expect(store.receive(Readable.from([Buffer.alloc(50)]), 10)).rejects.toMatchObject({
      statusCode: 413,
    });
    expect((await readdir(dir)).filter((f) => f.endsWith('.part'))).toEqual([]);
  });

  it('cuts a stalled upload with 408 and leaves no temp file', async () => {
    const store = createApkStore(dir);
    const slow = new Readable({ read() {} });
    slow.push(Buffer.from('x'));
    await expect(store.receive(slow, 100, 50)).rejects.toMatchObject({
      statusCode: 408,
      code: 'apk_upload_stalled',
    });
    expect((await readdir(dir)).filter((f) => f.endsWith('.part'))).toEqual([]);
  });

  it('cuts a slow but steady upload at the total deadline', async () => {
    const store = createApkStore(dir);
    const drip = new Readable({ read() {} });
    const t = setInterval(() => drip.push(Buffer.from('x')), 10);
    try {
      await expect(store.receive(drip, 1000, 1000, 120)).rejects.toMatchObject({
        statusCode: 408,
      });
    } finally {
      clearInterval(t);
    }
    expect((await readdir(dir)).filter((f) => f.endsWith('.part'))).toEqual([]);
  });

  it('an aborted upload is a 400 and leaves no temp file', async () => {
    const store = createApkStore(dir);
    const broken = new Readable({ read() {} });
    broken.push(Buffer.from('x'));
    setTimeout(() => broken.destroy(new Error('socket closed')), 10);
    await expect(store.receive(broken, 100, 5000)).rejects.toMatchObject({ statusCode: 400 });
    expect((await readdir(dir)).filter((f) => f.endsWith('.part'))).toEqual([]);
  });
});

describe('sweep', () => {
  it('removes old temp files only, never a final file or a fresh part', async () => {
    const store = createApkStore(dir);
    const old = join(dir, '.upload-aaaa.part');
    const fresh = join(dir, '.upload-bbbb.part');
    const final = join(dir, 'c0ffee.apk');
    for (const p of [old, fresh, final]) await writeFile(p, 'x');
    const past = new Date(Date.now() - 2 * 3_600_000);
    await utimes(old, past, past);
    await utimes(final, past, past);
    expect(await store.sweep()).toBe(1);
    const left = await readdir(dir);
    expect(left).toContain('.upload-bbbb.part');
    expect(left).toContain('c0ffee.apk');
    expect(left).not.toContain('.upload-aaaa.part');
  });
});
