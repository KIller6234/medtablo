// Server-side cost of /api/player/state with translations (4.3d): 200 doctors x rotation languages.
// Run: npx vitest run --config scripts/perf/vitest.perf.config.ts scripts/perf/state-server.perf.ts
import { gzipSync, brotliCompressSync } from 'node:zlib';
import { cleanTranslations, translationsFor, playerStateSchema } from '@medtablo/shared';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { buildPlayerState } from '../../apps/server/src/screens/player-state.js';
import { makeKit, type Kit } from '../../apps/server/src/screens/test-kit.js';

let k: Kit;
beforeAll(async () => {
  k = await makeKit({ prefix: 'perf-st' });
}, 600_000);
afterAll(async () => {
  await k.db.doctor.deleteMany({ where: { organizationId: k.ids.org } });
  await k.db.settings.deleteMany({ where: { organizationId: k.ids.org } });
  await k.db.language.deleteMany({ where: { organizationId: k.ids.org } });
  await k.close();
});

// Deterministic vocabulary text (not repeated words), per language alphabet.
let seed = 7;
const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
const SYL: Record<string, string[]> = {
  uk: 'ко на ри ма то ле ві ша ге бу до зи ан ст пе'.split(' '),
  en: 'ka na ri ma to le vi sha ge bu do zi an st pe th ch'.split(' '),
};
const word = (a: string, n: number) =>
  Array.from({ length: n }, () => SYL[a]![(rnd() * SYL[a]!.length) | 0]).join('');
const text = (a: string, len: number) => {
  let s = '';
  while (s.length < len) s += (s ? ' ' : '') + word(a, 2 + ((rnd() * 3) | 0));
  return s.slice(0, len);
};
const ALL = ['en', 'de', 'pl', 'fr', 'es', 'cs', 'sk', 'ro', 'hu', 'it'];

const stats = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return {
    med: +s[s.length >> 1]!.toFixed(2),
    p95: +s[Math.floor(s.length * 0.95)]!.toFixed(2),
    min: +s[0]!.toFixed(2),
  };
};

// Pooled mode = how a real clinic looks: ~25 specialties, ~150 surnames, 8 stock notes (25% of doctors).
const pool = (a: string, size: number, len: number) =>
  Array.from({ length: size }, () => text(a, len));
async function seedDocs(
  n: number,
  lens: [number, number, number],
  rotation: string[],
  stored: string[],
  pooled = false,
) {
  const P = pooled
    ? {
        spec: {
          uk: pool('uk', 25, lens[0]),
          ...Object.fromEntries(stored.map((c) => [c, pool('en', 25, lens[0])])),
        } as Record<string, string[]>,
        sur: {
          uk: pool('uk', 150, lens[1] - 6),
          ...Object.fromEntries(stored.map((c) => [c, pool('en', 150, lens[1] - 6)])),
        } as Record<string, string[]>,
        note: {
          uk: pool('uk', 8, lens[2]),
          ...Object.fromEntries(stored.map((c) => [c, pool('en', 8, lens[2])])),
        } as Record<string, string[]>,
      }
    : null;
  await k.db.doctor.deleteMany({ where: { organizationId: k.ids.org } });
  await k.db.language.deleteMany({ where: { organizationId: k.ids.org } });
  await k.db.floor.deleteMany({ where: { organizationId: k.ids.org } });
  const f = await k.floor(1);
  for (const c of stored)
    await k.db.language.create({ data: { organizationId: k.ids.org, code: c, name: c } });
  await k.db.settings.deleteMany({ where: { organizationId: k.ids.org } });
  await k.db.settings.create({
    data: {
      organizationId: k.ids.org,
      langRotation: { langs: ['uk', ...rotation], seconds: 15 },
      alerts: {},
      queue: {},
    },
  });
  await k.db.doctor.createMany({
    data: Array.from({ length: n }, (_, i) => {
      const si = (rnd() * 25) | 0,
        ni = (rnd() * 150) | 0,
        oi = (rnd() * 8) | 0,
        hasNote = rnd() < 0.25;
      const ini = `${'АБВГДЕ'[(rnd() * 6) | 0]}.${'АБВГДЕ'[(rnd() * 6) | 0]}.`;
      return {
        organizationId: k.ids.org,
        floorId: f,
        spec: P ? P.spec.uk![si]! : text('uk', lens[0]),
        name: P ? `${P.sur.uk![ni]!} ${ini}` : text('uk', lens[1]),
        note: P ? (hasNote ? P.note.uk![oi]! : '') : text('uk', lens[2]),
        cabinet: String(100 + i),
        hours: ['08:00–14:00', '08:00–14:00', '', '10:00–16:00', ''],
        sortOrder: i,
        translations: Object.fromEntries(
          stored.map((c) => [
            c,
            P
              ? {
                  spec: P.spec[c]![si]!,
                  name: `${P.sur[c]![ni]!} ${ini}`,
                  ...(hasNote ? { note: P.note[c]![oi]! } : {}),
                }
              : {
                  spec: text('en', lens[0]),
                  name: text('en', lens[1]),
                  ...(lens[2] ? { note: text('en', lens[2]) } : {}),
                },
          ]),
        ),
      };
    }),
  });
  return k.pairScreen('Т', null);
}

describe('server state cost', () => {
  const cases: {
    label: string;
    lens: [number, number, number];
    rot: string[];
    stored: string[];
    pooled?: boolean;
  }[] = [
    {
      label: 'POOLED realistic 30/34/20, rotation uk+4',
      lens: [30, 34, 20],
      rot: ALL.slice(0, 4),
      stored: ALL.slice(0, 4),
      pooled: true,
    },
    {
      label: 'POOLED long 60/60/100, rotation uk+4',
      lens: [60, 60, 100],
      rot: ALL.slice(0, 4),
      stored: ALL.slice(0, 4),
      pooled: true,
    },
    {
      label: 'realistic 30/28/20, rotation uk+4, 4 stored',
      lens: [30, 28, 20],
      rot: ALL.slice(0, 4),
      stored: ALL.slice(0, 4),
    },
    {
      label: 'realistic 30/28/20, rotation uk+4, 10 stored (6 unused)',
      lens: [30, 28, 20],
      rot: ALL.slice(0, 4),
      stored: ALL,
    },
    {
      label: 'long 60/60/100, rotation uk+4, 4 stored',
      lens: [60, 60, 100],
      rot: ALL.slice(0, 4),
      stored: ALL.slice(0, 4),
    },
    { label: 'no translations, rotation uk only', lens: [30, 28, 20], rot: [], stored: [] },
  ];
  for (const c of cases) {
    it(c.label, async () => {
      const s = await seedDocs(200, c.lens, c.rot, c.stored, c.pooled);
      const screen = { id: s.id, organizationId: k.ids.org, floorId: null, name: 'Т' };
      // query counter through a client extension
      let queries = 0;
      const counted = k.db.$extends({
        query: {
          $allOperations({ args, query }) {
            queries++;
            return query(args);
          },
        },
      }) as typeof k.db;
      await buildPlayerState(counted, screen, Date.now()); // warm
      queries = 0;
      await buildPlayerState(counted, screen, Date.now());
      const q = queries;
      const total: number[] = [];
      for (let i = 0; i < 60; i++) {
        const t = performance.now();
        await buildPlayerState(k.db, screen, Date.now());
        total.push(performance.now() - t);
      }
      const state = await buildPlayerState(k.db, screen, Date.now());
      const ser: number[] = [];
      let json = '';
      for (let i = 0; i < 60; i++) {
        const t = performance.now();
        json = JSON.stringify(state);
        ser.push(performance.now() - t);
      }
      const gz: number[] = [];
      let gzLen = 0;
      for (let i = 0; i < 20; i++) {
        const t = performance.now();
        gzLen = gzipSync(json).length;
        gz.push(performance.now() - t);
      }
      const br = brotliCompressSync(json).length;
      // pure CPU of translation cutting over the stored rows (what the SQL returns)
      const rows = await k.db.doctor.findMany({
        where: { organizationId: k.ids.org },
        select: { translations: true },
      });
      const trLangs = c.rot;
      const cpuClean: number[] = [];
      const cpuCut: number[] = [];
      for (let i = 0; i < 30; i++) {
        let t = performance.now();
        for (const r of rows) cleanTranslations(r.translations, 'doctor');
        cpuClean.push(performance.now() - t);
        t = performance.now();
        for (const r of rows) translationsFor(r.translations, 'doctor', trLangs);
        cpuCut.push(performance.now() - t);
      }
      const dbOnly: number[] = [];
      for (let i = 0; i < 30; i++) {
        const t = performance.now();
        await k.db.doctor.findMany({
          where: { organizationId: k.ids.org },
          select: {
            id: true,
            spec: true,
            name: true,
            cabinet: true,
            hours: true,
            note: true,
            isOff: true,
            translations: true,
          },
        });
        dbOnly.push(performance.now() - t);
      }
      const storedJson = JSON.stringify(rows.map((r) => r.translations)).length;
      // http-level (inject) incl. auth + liveness touch
      const http: number[] = [];
      for (let i = 0; i < 40; i++) {
        const t = performance.now();
        k.clock.advance(10_000);
        const r = await k.player('GET', '/api/player/state', { token: s.token });
        if (r.statusCode !== 200) throw new Error('status ' + r.statusCode);
        http.push(performance.now() - t);
      }
      const t0 = performance.now();
      playerStateSchema.parse(JSON.parse(json));
      const parseMs = performance.now() - t0;
      console.log(
        JSON.stringify({
          case: c.label,
          queriesPerState: q,
          rawKB: +(json.length / 1024).toFixed(1),
          rawBytes: Buffer.byteLength(json),
          gzipKB: +(gzLen / 1024).toFixed(1),
          brotliKB: +(br / 1024).toFixed(1),
          storedTranslationsKBfromDB: +(storedJson / 1024).toFixed(1),
          buildStateMs: stats(total),
          dbDoctorQueryMs: stats(dbOnly),
          jsonStringifyMs: stats(ser),
          gzipMs: stats(gz),
          cleanTranslations200rowsMs: stats(cpuClean),
          translationsFor200rowsMs: stats(cpuCut),
          httpInjectMs: stats(http),
          zodParseFirstMs: +parseMs.toFixed(2),
        }),
      );
    });
  }
});
