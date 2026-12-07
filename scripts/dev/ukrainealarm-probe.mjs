// Manual live check of the Ukraine Alarm integration (task U.10). The customer runs it, not an agent:
//
//   node --import tsx scripts/dev/ukrainealarm-probe.mjs [--org-oblast <0..26>] [--region <id>] [--wait]
//
// It reads UKRAINEALARM_TOKEN from the environment or from the repo `.env`, makes exactly ONE
// `GET /api/v3/alerts` with the same client code the server uses, and prints only a summary: the
// outcome class, counts, the 27-character map and the level an organization of the given oblast
// (and optional district/community id) would see. It NEVER prints the key, a header or a body.
//
// Rate limit: the provider's limit is low and unknown, so a request is refused when the previous
// one was less than 65 s ago (`--wait` sleeps instead).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = new URL('../../', import.meta.url);
const STAMP = fileURLToPath(new URL('.data/ukrainealarm-last-request', ROOT));
const MIN_GAP_MS = 65_000;
const args = process.argv.slice(2);
const arg = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

function readKey() {
  let key = process.env.UKRAINEALARM_TOKEN;
  if (!key) {
    const envPath = fileURLToPath(new URL('.env', ROOT));
    if (existsSync(envPath)) {
      for (const line of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
        const m = /^\s*UKRAINEALARM_TOKEN\s*=\s*(.*?)\s*$/.exec(line);
        if (m) key = m[1].replace(/^(['"])(.*)\1$/, '$2');
      }
    }
  }
  return key;
}

const key = readKey();
if (!key || !/^[\x21-\x7e]{16,128}$/.test(key)) {
  console.error(
    'UKRAINEALARM_TOKEN is missing or malformed: set it in .env (the value is never printed).',
  );
  process.exit(1);
}

const last = existsSync(STAMP) ? Number(readFileSync(STAMP, 'utf8')) : 0;
const wait = last + MIN_GAP_MS - Date.now();
if (Number.isFinite(wait) && wait > 0) {
  if (args.includes('--wait')) await new Promise((r) => setTimeout(r, wait));
  else {
    console.error(
      `Too soon: the last request was ${Math.round((MIN_GAP_MS - wait) / 1000)} s ago. Wait ${Math.ceil(wait / 1000)} s (or use --wait).`,
    );
    process.exit(2);
  }
}
mkdirSync(fileURLToPath(new URL('.data/', ROOT)), { recursive: true });
writeFileSync(STAMP, String(Date.now()));

const { createAlertsClient } = await import('../../apps/server/src/alerts/upstream.ts');
const { derive } = await import('../../apps/server/src/alerts/derive.ts');
const { REGIONS, regionBelongsToOblast } =
  await import('../../apps/server/src/alerts/regions/regions.ts');
const { ALERT_OBLASTS, ALERT_OBLAST_REGION_IDS, computeLevel } = await import('@medtablo/shared');

const client = createAlertsClient({ baseUrl: 'https://api.ukrainealarm.com', token: key });
const started = Date.now();
const r = await client.alerts();
const ms = Date.now() - started;
if (r.kind !== 'ok') {
  console.log(
    `RESULT: error kind=${r.error.kind}${r.error.httpStatus ? ` http=${r.error.httpStatus}` : ''}${r.error.retryAfterSec ? ` retryAfterSec=${r.error.retryAfterSec}` : ''} in ${ms} ms`,
  );
  process.exit(3);
}
const d = derive(r.snapshot);
const map = d.mapString();
console.log(
  `RESULT: ok in ${ms} ms; entries=${r.snapshot.entries}, distinct AIR alerts=${d.airAlerts}`,
);
console.log(
  `unknown region ids: ${d.unknownRegions.length ? d.unknownRegions.join(', ') : 'none'}`,
);
console.log(`ignored (non-AIR) alerts: ${JSON.stringify(d.ignoredTypes)}`);
console.log(`map (27, slot order, R Y P N U): ${map}`);
for (let i = 0; i < 27; i++) {
  if (map[i] !== 'N') console.log(`  slot ${String(i).padStart(2)} ${map[i]}  ${ALERT_OBLASTS[i]}`);
}

const slotArg = arg('--org-oblast');
if (slotArg !== undefined) {
  const slot = Number(slotArg);
  const regionId = arg('--region') ?? null;
  if (!Number.isInteger(slot) || slot < 0 || slot > 26) {
    console.error('--org-oblast must be 0..26');
    process.exit(1);
  }
  const oblastId = ALERT_OBLAST_REGION_IDS[slot];
  const okRegion = regionId === null || regionBelongsToOblast(regionId, slot);
  if (!okRegion) console.log(`note: region ${regionId} is not in ${ALERT_OBLASTS[slot]}: ignored`);
  const region = regionId && okRegion ? d.statusOf(regionId) : null;
  const oblast = oblastId ? d.statusOf(oblastId) : 'N';
  for (const partialAsYellow of [true, false]) {
    const level = computeLevel({
      oblast,
      regionId: okRegion ? regionId : null,
      region,
      partialAsYellow,
    });
    console.log(
      `organization ${ALERT_OBLASTS[slot]}${regionId ? ` + ${REGIONS.get(regionId)?.name ?? regionId}` : ''}: oblast=${oblast}${region ? ` region=${region}` : ''} partialAsYellow=${partialAsYellow} -> ${level}`,
    );
  }
}
