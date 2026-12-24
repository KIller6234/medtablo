import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { foreignPrefixes, manifestOf, stripExports } from '../../sw-plugin.js';
import { DEFAULT_CABINET_BASE_PATH } from '../pairing/cabinet-address.js';
import { FOREIGN_PREFIXES } from './worker.js';

const playerRoot = fileURLToPath(new URL('../../', import.meta.url));

describe('manifestOf', () => {
  const files = [
    { fileName: 'index.html', source: '<html>a</html>' },
    { fileName: 'assets/index-AAA.js' },
    { fileName: 'assets/index-BBB.css' },
    { fileName: 'assets/index-AAA.js.map' },
    { fileName: 'sw.js' },
  ];
  it('lists the shell and the hashed assets as absolute paths; no maps, no workers', () => {
    expect(manifestOf(files).precache).toEqual([
      '/index.html',
      '/assets/index-AAA.js',
      '/assets/index-BBB.css',
    ]);
  });
  it('the preview chunk is lazy: not precached, but listed apart (ADR 0055)', () => {
    const withPreview = [
      ...files,
      { fileName: 'assets/previewEntry-PPP.js' },
      { fileName: 'assets/previewEntry-QQQ.css' },
    ];
    const m = manifestOf(withPreview);
    expect(m.precache).toEqual(['/index.html', '/assets/index-AAA.js', '/assets/index-BBB.css']);
    expect(m.lazy).toEqual(['/assets/previewEntry-PPP.js', '/assets/previewEntry-QQQ.css']);
    // It still changes the build id: the worker is a new one when the chunk changes.
    expect(manifestOf(withPreview).buildId).not.toBe(manifestOf(files).buildId);
    expect(manifestOf(files).lazy).toEqual([]);
  });
  it('the build id follows the content: other asset, other html or other worker = other id', () => {
    const id = (f: typeof files, w = 'w') => manifestOf(f, '/', w).buildId;
    expect(id(files)).toMatch(/^[0-9a-f]{10}$/);
    expect(id([...files].reverse())).toBe(id(files));
    expect(id([...files, { fileName: 'assets/new-CCC.js' }])).not.toBe(id(files));
    expect(
      id(files.map((f) => (f.fileName === 'index.html' ? { ...f, source: 'b' } : f))),
    ).not.toBe(id(files));
    expect(id(files, 'w2')).not.toBe(id(files));
  });
});

describe('foreignPrefixes', () => {
  it('defaults to the two built-in base paths', () => {
    expect(foreignPrefixes({})).toEqual(['/admin', '/organization', '/widget']);
  });
  it('adds the configured paths, normalized, without duplicates', () => {
    expect(
      foreignPrefixes({ VITE_CABINET_BASE_PATH: 'clinic/', VITE_SUPERADMIN_BASE_PATH: '/ops' }),
    ).toEqual(['/admin', '/organization', '/widget', '/clinic', '/ops']);
    expect(foreignPrefixes({ VITE_CABINET_BASE_PATH: '/organization' })).toEqual([
      '/admin',
      '/organization',
      '/widget',
    ]);
  });
  it('ignores empty values, the site root and values with odd characters', () => {
    expect(
      foreignPrefixes({ VITE_CABINET_BASE_PATH: '/', VITE_SUPERADMIN_BASE_PATH: '/a b?x' }),
    ).toEqual(['/admin', '/organization', '/widget']);
  });
  it('the defaults agree with the worker, the pairing screen and the server config', () => {
    const server = readFileSync(
      fileURLToPath(new URL('../../../server/src/config.ts', import.meta.url)),
      'utf8',
    );
    expect(server).toContain("e.SUPERADMIN_BASE_PATH ?? '/admin'");
    expect(server).toContain("e.CABINET_BASE_PATH ?? '/organization'");
    expect(foreignPrefixes({})).toEqual([...FOREIGN_PREFIXES]);
    expect(FOREIGN_PREFIXES).toContain(DEFAULT_CABINET_BASE_PATH);
  });
});

describe('stripExports', () => {
  it('turns the module into a classic script', () => {
    expect(stripExports('export const a = 1;\nexport function f() {}\nconst b = 2;')).toBe(
      'const a = 1;\nfunction f() {}\nconst b = 2;',
    );
  });
});

describe('vite build', () => {
  let out: string;
  beforeAll(async () => {
    out = mkdtempSync(join(tmpdir(), 'medtablo-sw-'));
    await build({
      root: playerRoot,
      logLevel: 'silent',
      build: { outDir: out, emptyOutDir: true },
    });
  }, 60_000);
  afterAll(() => rmSync(out, { recursive: true, force: true }));

  const run = (file: string) => {
    const handlers: Record<string, unknown> = {};
    const scope = { addEventListener: (t: string, fn: unknown) => (handlers[t] = fn) };
    new Function('self', readFileSync(join(out, file), 'utf8'))(scope);
    return handlers;
  };

  it('emits sw.js and sw-kill.js next to index.html, with no module syntax', () => {
    expect(readdirSync(out).sort()).toEqual(['assets', 'index.html', 'sw-kill.js', 'sw.js']);
    for (const f of ['sw.js', 'sw-kill.js']) {
      expect(readFileSync(join(out, f), 'utf8')).not.toMatch(/^\s*(export|import)\s/m);
    }
  });

  it('sw.js carries the manifest: shell + the hashed files that really exist', () => {
    const text = readFileSync(join(out, 'sw.js'), 'utf8');
    const cfg = JSON.parse(/installWorker\(self, (\{.*\})\);\s*$/.exec(text)![1]!) as {
      buildId: string;
      precache: string[];
      lazy: string[];
      foreign: string[];
      kill?: boolean;
    };
    const assets = readdirSync(join(out, 'assets')).map((f) => `/assets/${f}`);
    expect(cfg.kill).toBeUndefined();
    expect(cfg.foreign).toEqual(['/admin', '/organization', '/widget']);
    expect(cfg.buildId).toMatch(/^[0-9a-f]{10}$/);
    expect([...cfg.precache, ...cfg.lazy].sort()).toEqual(['/index.html', ...assets].sort());
    expect(cfg.lazy.length).toBeGreaterThan(0);
    expect(cfg.precache.some((p) => p.includes('previewEntry'))).toBe(false);
    expect(cfg.precache.some((p) => /\/assets\/index-[\w-]+\.js$/.test(p))).toBe(true);
  });

  it('sw-kill.js has the same manifest but is the kill variant', () => {
    const t = (f: string) => readFileSync(join(out, f), 'utf8');
    expect(t('sw-kill.js')).toContain('"kill":true');
    expect(t('sw.js')).not.toContain('"kill"');
  });

  it('the generated scripts run as a classic script: sw.js handles fetch, the kill one does not', () => {
    expect(Object.keys(run('sw.js')).sort()).toEqual(['activate', 'fetch', 'install']);
    expect(Object.keys(run('sw-kill.js')).sort()).toEqual(['activate', 'install']);
  });
});
