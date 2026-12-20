// The schedule widget for a clinic's own site (ADR 0040): a SEPARATE build, so it adds nothing to the
// board's bundle or its service worker precache. Output `dist-widget/`: `widget.html` with hashed
// assets, and `widget.js` (the loader: one classic script under a stable name). deploy.sh copies
// the folder into `www/` next to the board.
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { defineConfig, type Plugin } from 'vite';

const file = (path: string) => fileURLToPath(new URL(path, import.meta.url));

function loaderPlugin(): Plugin {
  return {
    name: 'medtablo-widget-loader',
    async generateBundle() {
      const out = await build({
        entryPoints: [file('./src/widget/loader.ts')],
        bundle: true,
        format: 'iife',
        target: 'es2018',
        minify: true,
        write: false,
        legalComments: 'none',
      });
      this.emitFile({ type: 'asset', fileName: 'widget.js', source: out.outputFiles[0]!.text });
    },
  };
}

export default defineConfig({
  plugins: [loaderPlugin()],
  build: {
    outDir: 'dist-widget',
    rollupOptions: { input: file('./widget.html') },
  },
});
