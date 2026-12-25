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
// 4. The Public Suffix List (tldts, packages/shared `embed-psl.ts`, about 110 KB) belongs to the server and the
// cabinet only (ADR 0029): the player decides with `APPROX_RULES`. A marker is cut from the installed
// package itself (a stretch of its trie data, without blanks as a minifier writes it), so the check follows
// version changes; it must be found in the admin bundle (which does use the list), or the marker is wrong.
function pslMarker() {
  const file = fileURLToPath(
    new URL('../node_modules/tldts/dist/es6/src/data/trie.js', import.meta.url),
  );
  if (!existsSync(file)) return null;
  const data = readFileSync(file, 'utf8').replace(/\s+/g, '');
  const at = data.indexOf('nodeFlags=');
  return at < 0 ? null : data.slice(at + 400, at + 520);
}
const PSL_MARKER = pslMarker();
let pslBad = 0;
if (PSL_MARKER === null) {
  console.error(
    'player bundle: cannot read the tldts data to build the PSL marker (check the script)',
  );
  pslBad++;
} else {
  pslBad += scan('apps/player/dist', 'player bundle', [
    [
      'contains the Public Suffix List (tldts); use APPROX_RULES',
      (text) => text.replace(/\s+/g, '').includes(PSL_MARKER),
    ],
  ]);
  const adminDir = root('apps/admin/dist');
  if (!existsSync(adminDir)) {
    // Without it nothing proves that the marker still matches, so a pass would mean nothing.
    console.error('admin bundle: apps/admin/dist not found, the PSL check cannot be trusted');
    pslBad++;
  } else {
    const found = walk(adminDir)
      .filter((f) => f.endsWith('.js'))
      .some((f) => readFileSync(f, 'utf8').replace(/\s+/g, '').includes(PSL_MARKER));
    if (!found) {
      console.error(
        'admin bundle: the PSL marker is not found, so the player check proves nothing',
      );
      pslBad++;
    }
  }
}

// ADR 0006, raised by the 7.2 amendment of ADR 0012 and again by its stage-1 acceptance note: the
// whole player (js + css + html) stays within 112 KB gzip (100 -> 104 KB for the alert screen, map,
// siren, shell and queue block; 104 -> 112 KB for the ticker, shelter list, pairing and clock; measured
// 106.9 KB on 2026-12-15, so about 5 KB of headroom).
// ADR 0051 (owner decision 2026-12-23): sector boards are lazy chunks (dynamic `import()`), so there are two
// budgets. (a) The MAIN part (everything reachable from index.html by static imports and links, the service
// worker files and the html) is what every screen downloads before it draws anything: it stays near the old
// 112 KB (measured 112.7 KB on 2026-12-23 with the education wiring, limit 116 KB). (b) The WHOLE dist, lazy chunks
// included (what the service worker precaches): measured 118.8 KB on 2026-12-23, limit 128 KB for the education chunk
// and the next sectors (raised to 134 KB for sport and its shared sector chunk, ADR 0052). A sector must never put its code into (a): see the marker check below.
const PLAYER_MAIN_BUDGET = 116 * 1024;
// ADR 0052 (2026-12-23): the second sector product raises the whole-dist limit to 134 KB; the main limit stays.
// ADR 0054 (2026-12-24): the fourth sector (transport) raises it to 142 KB (it was 132.8 KB with culture, ADR 0053); the main limit stays.
// ADR 0055 (2026-12-24): the template preview of the cabinet (demo data of the five templates, its banner and the
// builder) is one lazy chunk that a real screen never downloads: the service worker does NOT precache it (`lazy` in
// sw.js). So the budgets are three: the precached part of the dist (everything but the preview chunk), 144 KB
// (it was 142 KB before; the shared files grew by the split of the sector loader), and the preview chunk on its own,
// 7 KB gzip (measured about 5.6 KB with its css). The main limit above stays.
// ADR 0056 (2026-12-24): the university mode (day grid, corpus paging, terms) raises the precached part to 160 KB
// (it was 143.6 of 144 KB with no room left; the owner allows raising the limit when a sector needs it).
const PLAYER_TOTAL_BUDGET = 160 * 1024;
const PREVIEW_BUDGET = 7 * 1024;
const PREVIEW_CHUNK = /previewEntry-[\w-]+\.(js|css)$/;
const gz = (f) => gzipSync(readFileSync(f), { level: 9 }).length;
const playerFiles = walk(root('apps/player/dist')).filter((f) => /\.(js|html|css)$/.test(f));
const previewFiles = playerFiles.filter((f) => PREVIEW_CHUNK.test(f));
const previewGzip = previewFiles.reduce((sum, f) => sum + gz(f), 0);
// What sw.js downloads at install (and what the old whole-dist limit meant): everything but the preview chunk.
const playerGzip = playerFiles
  .filter((f) => !PREVIEW_CHUNK.test(f))
  .reduce((sum, f) => sum + gz(f), 0);
// Main part: the static closure of index.html, the css it links, index.html itself and the worker files.
const playerDist = root('apps/player/dist');
const mainJs = new Set(staticClosure(playerDist));
const html = readFileSync(join(playerDist, 'index.html'), 'utf8');
const linkedCss = [...html.matchAll(/href="([^"]+\.css)"/g)].map((m) =>
  join(playerDist, m[1].replace(/^(\.\/|\/)/, '')),
);
const mainFiles = playerFiles.filter(
  (f) => mainJs.has(f) || linkedCss.includes(f) || /(index\.html|sw(-kill)?\.js)$/.test(f),
);
const mainGzip = mainFiles.reduce((sum, f) => sum + gz(f), 0);
let overBudget = 0;
if (mainGzip > PLAYER_MAIN_BUDGET) {
  overBudget++;
  console.error(`player main bundle: ${mainGzip} bytes gzip > ${PLAYER_MAIN_BUDGET} (ADR 0051)`);
}
if (playerGzip > PLAYER_TOTAL_BUDGET) {
  overBudget++;
  console.error(`player bundle: ${playerGzip} bytes gzip > ${PLAYER_TOTAL_BUDGET} (ADR 0055)`);
}
if (previewFiles.length === 0) {
  overBudget++;
  console.error('player bundle: the preview chunk (previewEntry-*) is missing (check the script)');
}
if (previewGzip > PREVIEW_BUDGET) {
  overBudget++;
  console.error(`player preview chunk: ${previewGzip} bytes gzip > ${PREVIEW_BUDGET} (ADR 0055)`);
}
// The worker must not precache the preview chunk, and must know it as lazy.
for (const swFile of ['sw.js', 'sw-kill.js']) {
  const sw = readFileSync(join(playerDist, swFile), 'utf8');
  const cfg = JSON.parse(/installWorker\(self, (\{.*\})\);\s*$/.exec(sw)?.[1] ?? 'null');
  if (
    !cfg ||
    cfg.precache.some((p) => /previewEntry-/.test(p)) ||
    !cfg.lazy?.some((p) => /previewEntry-/.test(p))
  ) {
    overBudget++;
    console.error(
      `${swFile}: the preview chunk must be in "lazy" and not in "precache" (ADR 0055)`,
    );
  }
}
// A sector board stays in its own chunk: its texts and its component must not be statically reachable.
const SECTOR_MARKERS = [
  'edu-subject',
  'edu-card',
  'edu-table',
  'edu-group-view',
  'playerEduSchema',
  'lessonsOver',
  'Заняття на сьогодні закінчилися',
  // The sport board (ADR 0052).
  'sport-name',
  'sport-card',
  'sport-table',
  'sport-venue-view',
  'playerSportSchema',
  'Зараз у залі',
  // The shared part of the sector boards (ADR 0052): the frame, the pager and the row fitting.
  'sector-measure',
  'sector-area',
  // The culture board (ADR 0053).
  'culture-name',
  'culture-card',
  'culture-view',
  'playerCultureSchema',
  'Зараз у залах',
  'Квитків немає',
  // The transport board (ADR 0054).
  'transport-table',
  'transport-next',
  'transport-view',
  'playerTransportSchema',
  'Найближче відправлення',
];
let sectorBad = 0;
for (const file of mainJs) {
  const text = readFileSync(file, 'utf8');
  for (const m of SECTOR_MARKERS) {
    if (text.includes(m)) {
      console.error(`${file}: sector board code ("${m}") is statically reachable from the entry`);
      sectorBad++;
    }
  }
}
for (const [chunk, name] of [
  [/EduBoard-[\w-]+\.js$/, 'education'],
  [/SportBoard-[\w-]+\.js$/, 'sport'],
  [/CultureBoard-[\w-]+\.js$/, 'culture'],
  [/TransportBoard-[\w-]+\.js$/, 'transport'],
  // The part both boards share (frame, pager, row fitting): one lazy chunk, not copied into each board.
  [/(useMoment|SectorFrame)-[\w-]+\.js$/, 'shared sector'],
]) {
  if (!playerFiles.some((f) => chunk.test(f))) {
    console.error(
      `player bundle: the lazy chunk of the ${name} board is missing (check the script)`,
    );
    sectorBad++;
  }
}
// The template preview of the cabinet (ADR 0055): its demo data and banner are a lazy chunk, never part of the
// entry a real screen downloads. Every marker must also be found somewhere in the dist, or it proves nothing.
const PREVIEW_MARKERS = [
  'Калинічев Станіслав',
  'Автовокзал «Центральний»',
  'Кіт у чоботях',
  'Карате',
  'ПЕРЕГЛЯД — демо-дані',
];
for (const m of PREVIEW_MARKERS) {
  if (!playerFiles.some((f) => readFileSync(f, 'utf8').includes(m))) {
    console.error(`player bundle: the preview marker "${m}" is not in the dist (check the script)`);
    sectorBad++;
  }
  for (const file of mainJs) {
    if (readFileSync(file, 'utf8').includes(m)) {
      console.error(`${file}: preview demo data ("${m}") is statically reachable from the entry`);
      sectorBad++;
    }
  }
}
overBudget += sectorBad;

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
if (playerBad + adminBad + overBudget + lazyBad + pslBad > 0) process.exit(1);
console.log(
  `player bundle: main ${(mainGzip / 1024).toFixed(1)} KB (budget 116 KB), precached dist ${(playerGzip / 1024).toFixed(1)} KB gzip (budget 160 KB), preview chunk ${(previewGzip / 1024).toFixed(1)} KB (budget 7 KB)`,
);
console.log(
  'bundles: no Excel libraries in the player, no Web Workers in the admin, zip code only in lazy admin chunks',
);
