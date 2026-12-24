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
  /** Downloaded when the worker installs: the shell and everything a screen needs. */
  precache: string[];
  /** Known to the worker but not downloaded at install: cached when first asked for (cache first after). */
  lazy: string[];
}

/** Chunks only the cabinet's template preview loads (ADR 0055): a real screen never needs them. */
const LAZY_ASSET = /^assets\/previewEntry-[\w-]+\.(js|css)$/;

const DEFAULT_FOREIGN = ['/admin', '/organization', '/widget'];

/**
 * Path prefixes of the other apps on the board's origin: the built-in defaults (ADR 0027; `/admin`
 * also held the old cabinet) plus the paths the server was configured with (`SUPERADMIN_BASE_PATH`,
 * `CABINET_BASE_PATH`), passed to the build as `VITE_SUPERADMIN_BASE_PATH` / `VITE_CABINET_BASE_PATH`.
 * A value with anything but path-safe characters is ignored.
 */
export function foreignPrefixes(env: Record<string, string | undefined>): string[] {
  const out = [...DEFAULT_FOREIGN];
  for (const raw of [env.VITE_CABINET_BASE_PATH, env.VITE_SUPERADMIN_BASE_PATH]) {
    const trimmed = (raw ?? '').trim().replace(/^\/+|\/+$/g, '');
    if (!/^[A-Za-z0-9._~-]+(\/[A-Za-z0-9._~-]+)*$/.test(trimmed)) continue;
    const prefix = `/${trimmed}`;
    if (!out.includes(prefix)) out.push(prefix);
  }
  return out;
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
    precache: [
      `${prefix}index.html`,
      ...names.filter((n) => !LAZY_ASSET.test(n)).map((n) => `${prefix}${n}`),
    ],
    lazy: names.filter((n) => LAZY_ASSET.test(n)).map((n) => `${prefix}${n}`),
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
        const foreign = foreignPrefixes(process.env);
        const build = { ...manifestOf(files, base, source + foreign.join()), foreign };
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
