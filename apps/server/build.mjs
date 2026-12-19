// Server build (esbuild). Bundles our own code AND the workspace package @medtablo/shared
// (it is raw TypeScript, Node cannot load it at runtime). Everything the server lists in
// "dependencies" stays external and is loaded from node_modules (prisma, argon2 have native parts).
// JSON imports (`with { type: 'json' }`) are inlined by esbuild.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const external = Object.keys(pkg.dependencies ?? {}).filter((n) => !n.startsWith('@medtablo/'));
// Shared's own runtime dependencies must be resolvable from the server too (asserted below).
const sharedPkg = JSON.parse(
  readFileSync(new URL('../../packages/shared/package.json', import.meta.url), 'utf8'),
);
for (const dep of Object.keys(sharedPkg.dependencies ?? {})) {
  if (!external.includes(dep)) external.push(dep);
}

// Every external must resolve from the server package (otherwise the bundle would fail at runtime).
const requireFromServer = createRequire(import.meta.url);
for (const dep of external) {
  try {
    requireFromServer.resolve(`${dep}/package.json`);
  } catch (err) {
    // Packages with an "exports" map may hide package.json: fall back to the entry point.
    try {
      requireFromServer.resolve(dep);
    } catch {
      throw new Error(`external "${dep}" does not resolve from apps/server: run npm ci`, {
        cause: err,
      });
    }
  }
}

await build({
  // Everything but index is a server owner's tool.
  entryPoints: {
    index: 'src/index.ts',
    'reset-password': 'src/reset-password-cli.ts',
    'platform-create-user': 'src/platform-user-cli.ts',
    'platform-recover': 'src/platform-recover-cli.ts',
    'create-superadmin': 'src/platform-superadmin-cli.ts',
    'create-organization': 'src/create-organization.ts',
    'send-test-mail': 'src/send-test-mail-cli.ts',
    'migrate-existing-org': 'src/migrate-existing-org.ts',
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  outdir: 'dist',
  // dist/index.js.map stays next to the bundle (apps/server/dist), never in www/; used by
  // `node --enable-source-maps` for readable stack traces.
  sourcemap: 'linked',
  external,
  // Allow CommonJS packages that are bundled to use require().
  banner: {
    js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
  },
  logLevel: 'info',
});
