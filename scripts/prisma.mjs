// Runs the Prisma CLI from the repo root, loading .env if present (Prisma 7 no longer does).
// Usage: node scripts/prisma.mjs <prisma args...>
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'node_modules/prisma/build/index.js');
const r = spawnSync(
  process.execPath,
  ['--env-file-if-exists=.env', cli, ...process.argv.slice(2)],
  { cwd: root, stdio: 'inherit' },
);
process.exit(r.status ?? 1);
