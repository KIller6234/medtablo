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
// ADR 0006, raised by the 7.2 amendment of ADR 0012 and again by its stage-1 acceptance note: the
// whole player (js + css + html) stays within 112 KB gzip (100 -> 104 KB for the alert screen, map,
// siren, shell and queue block; 104 -> 112 KB for the ticker, shelter list, pairing and clock; measured
// 106.9 KB on 2026-12-15, so about 5 KB of headroom).
const PLAYER_BUDGET = 112 * 1024;
const playerGzip = walk(root('apps/player/dist'))
  .filter((f) => /\.(js|html|css)$/.test(f))
  .reduce((sum, f) => sum + gzipSync(readFileSync(f), { level: 9 }).length, 0);
const overBudget = playerGzip > PLAYER_BUDGET ? 1 : 0;
if (overBudget)
  console.error(`player bundle: ${playerGzip} bytes gzip > ${PLAYER_BUDGET} (ADR 0006/0012)`);

// 3. The zip code (fflate, used by the Excel and languages tabs) must stay in lazy chunks: nothing
// reachable from index.html by STATIC imports (entry script, modulepreload links, `from"./x.js"`,
// `import"./x.js"`) may contain it. Dynamic `import("./x.js")` edges are the lazy boundary.
function staticClosure(distDir) {
  const html = readFileSync(join(distDir, 'index.html'), 'utf8');
  const start = [...html.matchAll(/(?:src|href)="([^"]+\.js)"/g)].map((m) => m[1]);
  const seen = new Set();
  const queue = start.map((u) =>
    join(distDir, u.replace(/^(\.\/|\/)/, '').replace(/^[^/]*\/(?=assets)/, '')),
  );
  while (queue.length > 0) {
    const file = queue.pop();
    if (seen.has(file) || !existsSync(file)) continue;
    seen.add(file);
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(/(?:\bfrom|\bimport)\s*["']\.\/([^"']+\.js)["']/g)) {
      queue.push(join(file, '..', m[1]));
    }
  }
  return [...seen];
}
const FFLATE_MARKERS = ['invalid block type', 'unexpected EOF'];
let lazyBad = 0;
const adminDist = root('apps/admin/dist');
if (existsSync(join(adminDist, 'index.html'))) {
  const reachable = staticClosure(adminDist);
  if (reachable.length === 0) {
    console.error('admin bundle: no static entry found in index.html (check the script itself)');
    lazyBad++;
  }
  for (const file of reachable) {
    const text = readFileSync(file, 'utf8');
    if (FFLATE_MARKERS.some((w) => text.includes(w))) {
      console.error(`${file}: fflate/zip code is statically reachable from the admin entry`);
      lazyBad++;
    }
  }
}
if (playerBad + adminBad + overBudget + lazyBad > 0) process.exit(1);
console.log(`player bundle: ${(playerGzip / 1024).toFixed(1)} KB gzip (budget 112 KB)`);
console.log(
  'bundles: no Excel libraries in the player, no Web Workers in the admin, zip code only in lazy admin chunks',
);
