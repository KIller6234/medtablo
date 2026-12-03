// Bundle barriers, run after `npm run build` (ADR 0004):
//  1. the Excel libraries must not end up in the player bundle;
//  2. the admin bundle must not create Web Workers (the production CSP has no worker-src).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { fileURLToPath, URL } from 'node:url';

const root = (p) => fileURLToPath(new URL(`../${p}/`, import.meta.url));
const walk = (d) =>
  readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)],
  );

function scan(dirName, label, forbidden) {
  const dir = root(dirName);
  if (!existsSync(dir)) {
    console.error(`${label}: ${dirName} not found. Run "npm run build" first.`);
    return 1;
  }
  let bad = 0;
  for (const file of walk(dir).filter((f) => /\.(js|html|css)$/.test(f))) {
    const text = readFileSync(file, 'utf8');
    for (const [name, test] of forbidden) {
      if (test(text)) {
        console.error(`${file}: ${name}`);
        bad++;
      }
    }
  }
  return bad;
}

const EXCEL = ['fflate', 'saxen', 'read-excel-file', 'write-excel-file'];
const playerBad = scan(
  'apps/player/dist',
  'player bundle',
  EXCEL.map((w) => [`contains "${w}"`, (text) => text.includes(w)]),
);
const adminBad = scan('apps/admin/dist', 'admin bundle', [
  [
    'creates a Web Worker (blocked by the production CSP)',
    (text) => /new\s+Worker\s*\(/.test(text),
  ],
]);
// ADR 0006: the whole player (js + css + html) stays within 100 KB gzip.
const PLAYER_BUDGET = 100 * 1024;
const playerGzip = walk(root('apps/player/dist'))
  .filter((f) => /\.(js|html|css)$/.test(f))
  .reduce((sum, f) => sum + gzipSync(readFileSync(f), { level: 9 }).length, 0);
const overBudget = playerGzip > PLAYER_BUDGET ? 1 : 0;
if (overBudget)
  console.error(`player bundle: ${playerGzip} bytes gzip > ${PLAYER_BUDGET} (ADR 0006)`);
if (playerBad + adminBad + overBudget > 0) process.exit(1);
console.log(`player bundle: ${(playerGzip / 1024).toFixed(1)} KB gzip (budget 100 KB)`);
console.log('bundles: no Excel libraries in the player, no Web Workers in the admin');
