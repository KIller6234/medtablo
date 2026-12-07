import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Plugin } from 'vite';
import { transformWithEsbuild, transformWithOxc } from 'vite';

const WORKER = new URL('./src/sw/worker.ts', import.meta.url);

export const SW_FILE = 'sw.js';
export const SW_KILL_FILE = 'sw-kill.js';

/** Remove `export ` from declarations: the worker is a classic script, not a module. */
export const stripExports = (js: string): string => js.replace(/^export\s+/gm, '');

export interface SwBuild {
  buildId: string;
  precache: string[];
}

/** The shell and every hashed file of the build, as same-origin paths; `buildId` follows the content. */
export function manifestOf(
  files: { fileName: string; source?: string | Uint8Array }[],
  base = '/',
  workerSource = '',
): SwBuild {
  const names = files
    .map((f) => f.fileName)
    .filter((n) => n !== SW_FILE && n !== SW_KILL_FILE && !n.endsWith('.map') && n !== 'index.html')
    .sort();
  const hash = createHash('sha256').update(workerSource);
  for (const n of names) hash.update(n).update('\0');
  const index = files.find((f) => f.fileName === 'index.html');
  hash.update(index?.source ?? '');
  const prefix = base.endsWith('/') ? base : `${base}/`;
  return {
    buildId: hash.digest('hex').slice(0, 10),
    precache: [`${prefix}index.html`, ...names.map((n) => `${prefix}${n}`)],
  };
}

/**
 * Emits `sw.js` (the worker with the build manifest) and `sw-kill.js` (the kill switch variant:
 * an operator copies it over `sw.js` and the boards unregister the worker, ADR 0012 amendment 66).
 * Production builds only; hand-written worker, no Workbox.
 */
export function swPlugin(): Plugin {
  let base = '/';
  return {
    name: 'medtablo-sw',
    apply: 'build',
    enforce: 'post',
    configResolved(config) {
      base = config.base;
    },
    generateBundle: {
      order: 'post',
      async handler(_options, bundle) {
        const source = readFileSync(WORKER, 'utf8');
        const out = await transformWithOxc(source, 'worker.ts', { lang: 'ts', target: 'es2019' });
        // Comments and whitespace out: sw.js and sw-kill.js count against the player's 100 KB budget.
        const code = (
          await transformWithEsbuild(stripExports(out.code), 'sw.js', {
            loader: 'js',
            minifyWhitespace: true,
            minifySyntax: true,
            legalComments: 'none',
          })
        ).code;
        const files = Object.values(bundle).map((c) => ({
          fileName: c.fileName,
          source: c.type === 'asset' ? c.source : undefined,
        }));
        const build = manifestOf(files, base, source);
        const emit = (fileName: string, config: object) =>
          this.emitFile({
            type: 'asset',
            fileName,
            source: `${code}\ninstallWorker(self, ${JSON.stringify(config)});\n`,
          });
        emit(SW_FILE, build);
        emit(SW_KILL_FILE, { ...build, kill: true });
      },
    },
  };
}
