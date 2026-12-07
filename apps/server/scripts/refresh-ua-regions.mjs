// Regenerates apps/server/src/alerts/regions/ua-regions.json from Ukraine Alarm GET /api/v3/regions
// (ADR 0015 decision 2). A MANUAL tool: the server never calls /regions at runtime.
//
//   node apps/server/scripts/refresh-ua-regions.mjs              one request, needs UKRAINEALARM_TOKEN
//   node apps/server/scripts/refresh-ua-regions.mjs --from-file regions.json   offline, no request
//   add --check to print the diff and write nothing
//
// The key is read from the environment or from the repo `.env` (never printed, never logged).
// Exactly ONE request is made, with a 1 MiB cap on decoded bytes and a hard 20 s deadline.
import { Buffer } from 'node:buffer';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const REGIONS_CAP_BYTES = 1024 * 1024;
export const MIN_REGIONS = 1500;
export const DEADLINE_MS = 20_000;
const DEFAULT_BASE = 'https://api.ukrainealarm.com';
export const OUT_FILE = new URL('../src/alerts/regions/ua-regions.json', import.meta.url);

/**
 * The provider lists these three city-communities as top-level "State"; for us they are
 * communities of their oblast (ADR 0015 decision 2): id -> oblast id.
 */
export const SYNTHETIC_PARENTS = { 564: '12', 926: '17', 1293: '22' };

/**
 * `{ states: [...] }` (nested) -> flat sorted `[{ id, name, type, parent }]`. Throws on a shape that
 * is not what the provider documented (a refresh must never write half-understood data).
 */
export function flattenRegions(json) {
  if (!json || typeof json !== 'object' || !Array.isArray(json.states)) {
    throw new Error('unexpected shape: no "states" array');
  }
  const out = [];
  const seen = new Set();
  const visit = (node, parent, depth) => {
    if (
      !node ||
      typeof node !== 'object' ||
      typeof node.regionId !== 'string' ||
      !/^[0-9]{1,6}$/.test(node.regionId) ||
      typeof node.regionName !== 'string' ||
      node.regionName === ''
    ) {
      throw new Error('unexpected region node');
    }
    if (seen.has(node.regionId)) throw new Error(`duplicate region id ${node.regionId}`);
    seen.add(node.regionId);
    const synthetic = depth === 0 ? SYNTHETIC_PARENTS[node.regionId] : undefined;
    let type = node.regionType;
    if (synthetic) type = 'Community';
    if (!['State', 'District', 'Community'].includes(type)) {
      throw new Error(`unexpected region type for ${node.regionId}`);
    }
    out.push({
      id: node.regionId,
      name: node.regionName,
      type,
      parent: synthetic ?? parent,
    });
    for (const c of node.regionChildIds ?? []) visit(c, node.regionId, depth + 1);
  };
  for (const s of json.states) visit(s, null, 0);
  return out.sort((a, b) => Number(a.id) - Number(b.id));
}

/** Added / removed / renamed / re-parented ids between two flat lists. */
export function diffRegions(oldList, newList) {
  const o = new Map(oldList.map((r) => [r.id, r]));
  const n = new Map(newList.map((r) => [r.id, r]));
  const added = newList.filter((r) => !o.has(r.id));
  const removed = oldList.filter((r) => !n.has(r.id));
  const renamed = newList.filter((r) => o.has(r.id) && o.get(r.id).name !== r.name);
  const moved = newList.filter((r) => o.has(r.id) && o.get(r.id).parent !== r.parent);
  return { added, removed, renamed, moved };
}

/** Refuses a list that is too small or lost an id the slot table needs. Returns problems ([] = ok). */
export function validateRegions(list, slotIds) {
  const problems = [];
  if (list.length < MIN_REGIONS) problems.push(`only ${list.length} regions (< ${MIN_REGIONS})`);
  const ids = new Set(list.map((r) => r.id));
  for (const id of slotIds) {
    if (id !== null && !ids.has(id)) problems.push(`slot region id ${id} is missing`);
  }
  return problems;
}

/** Reads the body with a hard cap on DECODED bytes (a compressed bomb is cut). */
async function readCapped(res, cap) {
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > cap) {
      await reader.cancel().catch(() => {});
      throw new Error('response too large');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function readKey() {
  let key = process.env.UKRAINEALARM_TOKEN;
  if (!key) {
    const envPath = fileURLToPath(new URL('../../../.env', import.meta.url));
    if (existsSync(envPath)) {
      for (const line of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
        const m = /^\s*UKRAINEALARM_TOKEN\s*=\s*(.*?)\s*$/.exec(line);
        if (m) key = m[1].replace(/^(['"])(.*)\1$/, '$2');
      }
    }
  }
  return key;
}

async function fetchRegions() {
  const key = readKey();
  if (!key || !/^[\x21-\x7e]{16,128}$/.test(key)) {
    throw new Error('UKRAINEALARM_TOKEN is missing or malformed (set it in .env)');
  }
  const base = process.env.UKRAINEALARM_API_BASE || DEFAULT_BASE;
  const { protocol, host } = new URL(base);
  if (protocol !== 'https:' || host !== 'api.ukrainealarm.com') {
    throw new Error('base URL is pinned to https://api.ukrainealarm.com'); // the key goes there
  }
  const ctl = new globalThis.AbortController();
  const timer = setTimeout(() => ctl.abort(), DEADLINE_MS);
  try {
    const res = await fetch(new URL('/api/v3/regions', base), {
      headers: { Authorization: key, Accept: 'application/json', 'Accept-Encoding': 'identity' },
      redirect: 'error',
      signal: ctl.signal,
    });
    if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
    return JSON.parse(await readCapped(res, REGIONS_CAP_BYTES));
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const args = process.argv.slice(2);
  const check = args.includes('--check');
  const fi = args.indexOf('--from-file');
  const json = fi >= 0 ? JSON.parse(readFileSync(args[fi + 1], 'utf8')) : await fetchRegions();
  const list = flattenRegions(json);
  // The slot table is TypeScript: read its ids from the text of level.ts (plain quoted ids and null).
  const slotIds = readSlotIdsFromSource();
  const problems = validateRegions(list, slotIds);
  if (problems.length) {
    console.error(`refusing to write: ${problems.join('; ')}`);
    process.exit(1);
  }
  const old = existsSync(OUT_FILE) ? JSON.parse(readFileSync(OUT_FILE, 'utf8')) : [];
  const d = diffRegions(old, list);
  console.log(
    `regions: ${list.length} (was ${old.length}); added ${d.added.length}, removed ${d.removed.length}, renamed ${d.renamed.length}, re-parented ${d.moved.length}`,
  );
  for (const [k, v] of Object.entries(d)) {
    for (const r of v.slice(0, 25)) console.log(`  ${k}: ${r.id} ${r.name}`);
    if (v.length > 25) console.log(`  ${k}: ... and ${v.length - 25} more`);
  }
  if (check) return;
  writeFileSync(OUT_FILE, serialize(list));
  console.log('written');
}

function readSlotIdsFromSource() {
  const src = readFileSync(
    new URL('../../../packages/shared/src/alerts/level.ts', import.meta.url),
    'utf8',
  );
  const m = /ALERT_OBLAST_REGION_IDS[^=]*=\s*\[([\s\S]*?)\];/.exec(src);
  if (!m) throw new Error('cannot read ALERT_OBLAST_REGION_IDS');
  return [...m[1].matchAll(/(?:'(\d+)'|\bnull\b)/g)].map((x) => x[1] ?? null);
}

/** One region per line: small diffs in git. */
export function serialize(list) {
  return `[\n${list.map((r) => `  ${JSON.stringify(r)}`).join(',\n')}\n]\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(`failed: ${e instanceof Error ? e.message : 'error'}`);
    process.exit(1);
  });
}
