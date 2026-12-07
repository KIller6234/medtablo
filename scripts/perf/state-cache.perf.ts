// Cost of the 5.1a state cache, ETag/304, write hook and publisher (ADR 0012), unit level.
// Run: npx vitest run --config scripts/perf/vitest.perf.config.ts scripts/perf/state-cache.perf.ts
// Uses app.inject and the embedded test Postgres only (no e2e stack, no sockets).
import { appendFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createPublisher } from '../../apps/server/src/realtime/publisher.js';
import { createStateCache } from '../../apps/server/src/screens/state-cache.js';
import { createVersions } from '../../apps/server/src/realtime/versions.js';
import { forOrganization, NOOP_HOOKS } from '../../apps/server/src/tenant.js';
import { makeKit, type Kit } from '../../apps/server/src/screens/test-kit.js';

setFlagsFromString('--expose-gc');
const gc = () => (runInNewContext('gc') as () => void)();
const out = (o: object) => {
  const line = JSON.stringify(o);
  console.log('PERF ' + line);
  if (process.env.PERF_OUT) appendFileSync(process.env.PERF_OUT, line + '\n');
};
const r2 = (n: number) => +n.toFixed(2);
const stats = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return {
    med: r2(s[s.length >> 1]!),
    p95: r2(s[Math.floor(s.length * 0.95)]!),
    max: r2(s.at(-1)!),
  };
};
const cpuMs = (a: NodeJS.CpuUsage) => {
  const d = process.cpuUsage(a);
  return r2((d.user + d.system) / 1000);
};

let k: Kit;
let seed = 11;
const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
const UK = 'ко на ри ма то ле ві ша ге бу до зи ан ст пе'.split(' ');
const EN = 'ka na ri ma to le vi sha ge bu do zi an st pe th ch'.split(' ');
const word = (a: string[], n: number) =>
  Array.from({ length: n }, () => a[(rnd() * a.length) | 0]).join('');
const text = (a: string[], len: number) => {
  let s = '';
  while (s.length < len) s += (s ? ' ' : '') + word(a, 2 + ((rnd() * 3) | 0));
  return s.slice(0, len);
};
const LANGS = ['en', 'de', 'pl', 'fr'];
const floorIds: string[] = [];
const doctorIds: string[] = [];
const allTokens: { token: string }[] = [];
const tokens: { token: string; floorId: string | null; id: string }[] = [];
const hours = ['08:00–14:00', '08:00–14:00', '', '10:00–16:00', ''];

beforeAll(async () => {
  k = await makeKit({ prefix: 'perf-sc' });
  const org = k.ids.org;
  for (let n = 1; n <= 3; n++) floorIds.push(await k.floor(n));
  for (const c of LANGS)
    await k.db.language.create({ data: { organizationId: org, code: c, name: c } });
  await k.db.settings.create({
    data: {
      organizationId: org,
      langRotation: { langs: ['uk', ...LANGS], seconds: 15 },
      alerts: {},
      queue: {},
    },
  });
  await k.db.doctor.createMany({
    data: Array.from({ length: 200 }, (_, i) => ({
      organizationId: org,
      floorId: floorIds[i % 3]!,
      spec: text(UK, 30),
      name: text(UK, 28),
      note: rnd() < 0.25 ? text(UK, 20) : '',
      cabinet: String(100 + i),
      hours,
      sortOrder: i,
      translations: Object.fromEntries(
        LANGS.map((c) => [c, { spec: text(EN, 30), name: text(EN, 28), note: text(EN, 12) }]),
      ),
    })),
  });
  doctorIds.push(
    ...(await k.db.doctor.findMany({ where: { organizationId: org }, select: { id: true } })).map(
      (d) => d.id,
    ),
  );
  // 200 screens inserted directly (the pairing flow has its own tests): floors 1..3 and "all".
  const rows = Array.from({ length: 200 }, (_, i) => {
    const token = 'st_' + createHash('sha256').update(`perf-${i}`).digest('base64url');
    const floorId = i % 4 === 3 ? null : floorIds[i % 4]!;
    return {
      token,
      floorId,
      row: {
        organizationId: org,
        name: `S${i}`,
        floorId,
        tokenHash: createHash('sha256').update(token).digest('hex'),
      },
    };
  });
  await k.db.screen.createMany({ data: rows.map((r) => r.row) });
  const ids = await k.db.screen.findMany({
    where: { organizationId: org },
    select: { id: true, tokenHash: true },
  });
  const byHash = new Map(ids.map((s) => [s.tokenHash, s.id]));
  for (const r of rows)
    tokens.push({ token: r.token, floorId: r.floorId, id: byHash.get(r.row.tokenHash)! });
  // 200 more all-floors screens: the one-key bursts need distinct tokens (120 requests/min per token)
  const extra = Array.from({ length: 200 }, (_, i) => {
    const token = 'st_' + createHash('sha256').update(`perf-all-${i}`).digest('base64url');
    return { token, hash: createHash('sha256').update(token).digest('hex') };
  });
  await k.db.screen.createMany({
    data: extra.map((e, i) => ({
      organizationId: org,
      name: `A${i}`,
      floorId: null,
      tokenHash: e.hash,
    })),
  });
  for (const e of extra) allTokens.push({ token: e.token });
}, 600_000);
afterAll(async () => {
  const o = { organizationId: k.ids.org };
  await k.db.doctor.deleteMany({ where: o });
  await k.db.settings.deleteMany({ where: o });
  await k.db.language.deleteMany({ where: o });
  await k.close();
});

const state = (t: { token: string }, inm?: string) =>
  k.app.inject({
    method: 'GET',
    url: '/api/player/state',
    headers: { authorization: `Bearer ${t.token}`, ...(inm ? { 'if-none-match': inm } : {}) },
  });
const bump = () => k.app.changes.versions.bump(k.ids.org);
const allFloor = () => tokens.find((t) => t.floorId === null)!;

describe('state cache perf', () => {
  it('1. cold vs warm vs 304 (200 doctors x uk+4 langs, all-floors screen)', async () => {
    k.clock.advance(120_000);
    const t = allFloor();
    await state(t); // JIT + liveness first write
    const cold: number[] = [];
    const warm: number[] = [];
    const nm: number[] = [];
    let cpu = process.cpuUsage();
    for (let i = 0; i < 60; i++) {
      bump();
      k.clock.advance(700);
      const s = performance.now();
      const r = await state(t);
      cold.push(performance.now() - s);
      expect(r.statusCode).toBe(200);
    }
    const coldCpu = cpuMs(cpu) / 60;
    const first = await state(t);
    const etag = first.headers.etag as string;
    const bytes = Buffer.byteLength(first.body);
    cpu = process.cpuUsage();
    for (let i = 0; i < 300; i++) {
      k.clock.advance(700);
      const s = performance.now();
      await state(t);
      warm.push(performance.now() - s);
    }
    const warmCpu = cpuMs(cpu) / 300;
    cpu = process.cpuUsage();
    for (let i = 0; i < 300; i++) {
      k.clock.advance(700);
      const s = performance.now();
      const r = await state(t, etag);
      nm.push(performance.now() - s);
      expect(r.statusCode).toBe(304);
    }
    const nmCpu = cpuMs(cpu) / 300;
    // the floor of every authenticated request: the token lookup alone
    const hash = createHash('sha256').update(t.token).digest('hex');
    const look: number[] = [];
    for (let i = 0; i < 300; i++) {
      const s = performance.now();
      await k.db.screen.findUnique({
        where: { tokenHash: hash },
        select: { id: true, organization: { select: { deletedAt: true } } },
      });
      look.push(performance.now() - s);
    }
    out({
      case: 'latency',
      bodyKB: r2(bytes / 1024),
      gzipKB: r2(gzipSync(first.body).length / 1024),
      coldMs: stats(cold),
      coldCpuMsPerReq: r2(coldCpu),
      warm200Ms: stats(warm),
      warmCpuMsPerReq: r2(warmCpu),
      n304Ms: stats(nm),
      n304CpuMsPerReq: r2(nmCpu),
      tokenLookupOnlyMs: stats(look),
    });
  });

  for (const n of [50, 200]) {
    it(`2. burst of ${n} screens after a write`, async () => {
      const subset = tokens.slice(0, n);
      await Promise.all(subset.map((t) => state(t))); // warm liveness (first write per screen) and cache
      const keys = new Set(subset.map((t) => t.floorId)).size;
      // a write through the tenant client (as every admin route does), then the request settles
      const hooks = k.app.changes.hooksFor({} as never);
      await forOrganization(k.db, k.ids.org, hooks).doctor.update({
        where: { id: doctorIds[0]! },
        data: { note: 'n' + n },
      });
      k.app.changes.settle({} as never);
      const spyExt = vi.spyOn(k.db, '$extends');
      const before = k.app.stateCache.stats();
      const h = monitorEventLoopDelay({ resolution: 1 });
      h.enable();
      const cpu = process.cpuUsage();
      const t0 = performance.now();
      const lat: number[] = [];
      const rs = await Promise.all(
        subset.map(async (t) => {
          const s = performance.now();
          const r = await state(t);
          lat.push(performance.now() - s);
          return r;
        }),
      );
      const total = performance.now() - t0;
      h.disable();
      const after = k.app.stateCache.stats();
      out({
        case: `burst ${n}`,
        distinctKeys: keys,
        statuses: [...new Set(rs.map((r) => r.statusCode))],
        dbBuilds: after.builds - before.builds,
        cacheMisses: after.misses - before.misses,
        shared: after.shared - before.shared,
        hits: after.hits - before.hits,
        buildCallsViaExtends: spyExt.mock.calls.length,
        totalMs: r2(total),
        reqLatencyMs: stats(lat),
        cpuMs: cpuMs(cpu),
        eventLoopLagMs: { p99: r2(h.percentile(99) / 1e6), max: r2(h.max / 1e6) },
      });
      spyExt.mockRestore();
      {
        // single key: N concurrent requests of distinct all-floors screens after one bump
        const list = allTokens.slice(0, n);
        await Promise.all(list.map((t) => state(t))); // liveness first write
        bump();
        const before = k.app.stateCache.stats();
        const t0 = performance.now();
        const h = monitorEventLoopDelay({ resolution: 1 });
        h.enable();
        const cpu = process.cpuUsage();
        const rs = await Promise.all(list.map((t) => state(t)));
        h.disable();
        const after = k.app.stateCache.stats();
        out({
          case: `burst ${n} one key`,
          statuses: [...new Set(rs.map((r) => r.statusCode))],
          dbBuilds: after.builds - before.builds,
          shared: after.shared - before.shared,
          hits: after.hits - before.hits,
          totalMs: r2(performance.now() - t0),
          cpuMs: cpuMs(cpu),
          eventLoopLagMs: { p99: r2(h.percentile(99) / 1e6), max: r2(h.max / 1e6) },
        });
      }
      {
        // the same burst while a long write keeps bumping the version (an import in flight)
        const list = allTokens.slice(0, n);
        bump();
        const before = k.app.stateCache.stats();
        let on = true;
        const bumper = (async () => {
          while (on) {
            bump();
            await new Promise((r) => setTimeout(r, 3));
          }
        })();
        const t0 = performance.now();
        const rs = await Promise.all(
          list.map(async (t, i) => {
            await new Promise((r) => setTimeout(r, i)); // arrivals spread over n ms
            return state(t);
          }),
        );
        on = false;
        await bumper;
        const after = k.app.stateCache.stats();
        out({
          case: `burst ${n} one key, version bumped every 3 ms, arrivals 1/ms`,
          statuses: [...new Set(rs.map((r) => r.statusCode))],
          dbBuilds: after.builds - before.builds,
          shared: after.shared - before.shared,
          hits: after.hits - before.hits,
          totalMs: r2(performance.now() - t0),
        });
      }
    });
  }

  it('3. write hook overhead and per-request extension cost', async () => {
    const org = k.ids.org;
    const id = doctorIds[5]!;
    const N = 400;
    const run = async (
      label: string,
      mk: () => { doctor: { update: (a: never) => Promise<unknown> } },
    ) => {
      for (let i = 0; i < 40; i++)
        await mk().doctor.update({ where: { id }, data: { note: 'w' + i } } as never);
      const xs: number[] = [];
      const cpu = process.cpuUsage();
      for (let i = 0; i < N; i++) {
        const s = performance.now();
        await mk().doctor.update({ where: { id }, data: { note: 'v' + i } } as never);
        xs.push(performance.now() - s);
      }
      return { label, ms: stats(xs), cpuMsPerOp: r2(cpuMs(cpu) / N) };
    };
    const plain = await run('plain db (no extension)', () => k.db as never);
    const noop = await run(
      'forOrganization per op, NOOP hooks',
      () => forOrganization(k.db, org, NOOP_HOOKS) as never,
    );
    const hooked = await run(
      'forOrganization per op, real hooks (dirty+bump)',
      () => forOrganization(k.db, org, k.app.changes.hooksFor({} as never)) as never,
    );
    const shared = forOrganization(k.db, org, NOOP_HOOKS);
    const reuse = await run('one scoped client reused, NOOP hooks', () => shared as never);
    // creation only
    const M = 5000;
    let s = performance.now();
    for (let i = 0; i < M; i++) forOrganization(k.db, org, NOOP_HOOKS);
    const createUs = ((performance.now() - s) / M) * 1000;
    gc();
    const h0 = process.memoryUsage().heapUsed;
    const keep: unknown[] = [];
    for (let i = 0; i < 2000; i++) keep.push(forOrganization(k.db, org, NOOP_HOOKS));
    gc();
    const perClientKB = (process.memoryUsage().heapUsed - h0) / 2000 / 1024;
    keep.length = 0;
    // the hook alone
    const hooks = k.app.changes.hooksFor({} as never);
    s = performance.now();
    for (let i = 0; i < 100_000; i++) hooks.onWrite(org);
    const hookUs = ((performance.now() - s) / 100_000) * 1000;
    // a read through the extension vs plain
    const readPlain: number[] = [];
    const readExt: number[] = [];
    for (let i = 0; i < 300; i++) {
      let t = performance.now();
      await k.db.floor.findFirst({ where: { organizationId: org } });
      readPlain.push(performance.now() - t);
      t = performance.now();
      await forOrganization(k.db, org, NOOP_HOOKS).floor.findFirst({});
      readExt.push(performance.now() - t);
    }
    out({
      case: 'write hook',
      plain,
      noop,
      hooked,
      reuse,
      forOrganizationCreateUs: r2(createUs),
      clientRetainedKB: r2(perClientKB),
      onWriteUs: r2(hookUs),
      readPlainMs: stats(readPlain),
      readExtPerOpMs: stats(readExt),
    });
  });

  it('3b. publisher under a write storm', async () => {
    const pubs: string[] = [];
    const p = createPublisher({ sink: (o) => void pubs.push(o), version: () => 1 });
    gc();
    const h0 = process.memoryUsage().heapUsed;
    let s = performance.now();
    for (let i = 0; i < 100_000; i++) p.schedule('org-1');
    const oneOrgUs = ((performance.now() - s) / 100_000) * 1000;
    const pending1 = p.pendingCount();
    s = performance.now();
    for (let i = 0; i < 10_000; i++) p.schedule('org-' + (i % 1000));
    const manyUs = ((performance.now() - s) / 10_000) * 1000;
    gc();
    const heapKB = (process.memoryUsage().heapUsed - h0) / 1024;
    const pendingMany = p.pendingCount();
    // time-based: continuous writes every 50 ms for 3.2 s must publish about once a second (max wait)
    p.flush();
    pubs.length = 0;
    const t0 = performance.now();
    while (performance.now() - t0 < 3200) {
      p.schedule('org-storm');
      await new Promise((r) => setTimeout(r, 50));
    }
    const during = pubs.length;
    await new Promise((r) => setTimeout(r, 400));
    out({
      case: 'publisher',
      scheduleOneOrgUs: r2(oneOrgUs),
      scheduleManyOrgsUs: r2(manyUs),
      pendingOneOrg: pending1,
      pendingAfter1000Orgs: pendingMany,
      heapKBfor1000Timers: r2(heapKB),
      publishesIn3200msOfWritesEvery50ms: during,
      publishesAfterQuiet: pubs.length,
    });
    p.close();
  });

  it('4. cache memory, splice, gzip warning cost', async () => {
    k.clock.advance(120_000);
    const t = allFloor();
    const r = await state(t);
    expect(r.statusCode).toBe(200);
    const body = r.body;
    const bodyChars = body.length;
    const utf8 = Buffer.byteLength(body);
    const rest = body.slice(body.indexOf(',') + 1);
    // memory of N distinct entries as the cache really stores them (string `rest` + etag)
    const versions = createVersions(1);
    const build = (i: number) => {
      const copy = rest.replace(/"cabinet":"(\d+)"/g, `"cabinet":"$1-${i}"`); // distinct string per key, same size order
      return Promise.resolve(JSON.parse('{' + copy));
    };
    for (const n of [50, 500]) {
      gc();
      const h0 = process.memoryUsage().heapUsed;
      const c = createStateCache({ versions, max: 500 });
      for (let i = 0; i < n; i++) await c.get('org' + i, null, () => build(i));
      gc();
      const mb = (process.memoryUsage().heapUsed - h0) / 1024 / 1024;
      out({
        case: `memory ${n} entries`,
        totalMB: r2(mb),
        perEntryKB: r2((mb * 1024) / n),
        sizeIs: c.size(),
      });
    }
    // string kind: one-byte vs two-byte
    const asciiish = rest.length;
    const buf = Buffer.from(rest);
    const sp: number[] = [];
    for (let i = 0; i < 2000; i++) {
      const s = performance.now();
      const x = `{"serverTime":"${new Date().toISOString()}",${rest}`;
      Buffer.byteLength(x); // what fastify does to send a string: flatten + utf8
      sp.push((performance.now() - s) * 1000);
    }
    const spBuf: number[] = [];
    for (let i = 0; i < 2000; i++) {
      const s = performance.now();
      Buffer.concat([Buffer.from(`{"serverTime":"${new Date().toISOString()}",`), buf]);
      spBuf.push((performance.now() - s) * 1000);
    }
    const gz: number[] = [];
    let gzLen = 0;
    for (let i = 0; i < 40; i++) {
      const s = performance.now();
      gzLen = gzipSync(rest).length;
      gz.push(performance.now() - s);
    }
    const hs: number[] = [];
    for (let i = 0; i < 200; i++) {
      const s = performance.now();
      createHash('sha256').update(rest).digest('hex');
      hs.push(performance.now() - s);
    }
    const js: number[] = [];
    const obj = JSON.parse('{' + rest);
    for (let i = 0; i < 100; i++) {
      const s = performance.now();
      JSON.stringify(obj);
      js.push(performance.now() - s);
    }
    out({
      case: 'body',
      chars: bodyChars,
      utf8Bytes: utf8,
      restChars: asciiish,
      gzipKB: r2(gzLen / 1024),
      spliceFlattenUtf8Us: stats(sp),
      spliceViaBufferUs: stats(spBuf),
      gzipWarnMs: stats(gz),
      sha256Ms: stats(hs),
      stringifyMs: stats(js),
      warnTriggersAt: '40 KB raw check (rest.length>=40960 chars) then gzip',
    });
  });

  it('5. write storm: 60 writes/min, 200 screens polling every 30 s (virtual minute, real CPU)', async () => {
    k.clock.advance(120_000);
    // each screen polls with its last ETag at a fixed phase inside the 30 s period
    const etags = new Map<string, string>();
    await Promise.all(
      tokens.map(async (t) => etags.set(t.token, (await state(t)).headers.etag as string)),
    );
    const phase = new Map(tokens.map((t, i) => [t.token, i % 30]));
    const before = k.app.stateCache.stats();
    const codes: Record<string, number> = {};
    const cpu = process.cpuUsage();
    const wall0 = performance.now();
    const h = monitorEventLoopDelay({ resolution: 1 });
    h.enable();
    const hooksOf = () => k.app.changes.hooksFor({} as never);
    for (let sec = 0; sec < 60; sec++) {
      const hk = hooksOf();
      await forOrganization(k.db, k.ids.org, hk).doctor.update({
        where: { id: doctorIds[sec % 200]! },
        data: { note: 's' + sec },
      });
      k.app.changes.settle({} as never);
      const due = tokens.filter((t) => phase.get(t.token) === sec % 30);
      await Promise.all(
        due.map(async (t) => {
          const r = await state(t, etags.get(t.token));
          codes[r.statusCode] = (codes[r.statusCode] ?? 0) + 1;
          if (r.statusCode === 200) etags.set(t.token, r.headers.etag as string);
        }),
      );
    }
    h.disable();
    const after = k.app.stateCache.stats();
    // every second of the virtual minute needs only the slice of real time spent: CPU% = cpu / 60 s
    const cpuTotal = cpuMs(cpu);
    out({
      case: 'write storm',
      writes: 60,
      polls: Object.values(codes).reduce((a, b) => a + b, 0),
      codes,
      buildsPerMin: after.builds - before.builds,
      hits: after.hits - before.hits,
      shared: after.shared - before.shared,
      serverCpuMsPerVirtualMinute: cpuTotal,
      cpuPercentOfOneCore: r2(cpuTotal / 600),
      realWallMs: r2(performance.now() - wall0),
      eventLoopLagMs: { p99: r2(h.percentile(99) / 1e6), max: r2(h.max / 1e6) },
    });
  });

  it('6. poll model: 30 s fallback poll and liveness write amplification', async () => {
    // a quiet 10 virtual minutes: every screen polls every 30 s (fallback) with If-None-Match.
    k.clock.advance(120_000);
    const etags = new Map<string, string>();
    for (const t of tokens) etags.set(t.token, (await state(t)).headers.etag as string);
    const spy = vi.spyOn(k.db, '$extends'); // forOrganization is called only by builds (none) and liveness writes
    const b0 = k.app.stateCache.stats();
    const cpu = process.cpuUsage();
    let polls = 0;
    const lat: number[] = [];
    for (let step = 0; step < 20; step++) {
      k.clock.advance(30_000);
      await Promise.all(
        tokens.map(async (t) => {
          const s = performance.now();
          const r = await state(t, etags.get(t.token));
          lat.push(performance.now() - s);
          expect(r.statusCode).toBe(304);
          polls++;
        }),
      );
    }
    const writes = spy.mock.calls.length; // 1 $extends per liveness write
    spy.mockRestore();
    const cpuTotal = cpuMs(cpu);
    // heartbeat cadence for comparison: 5 min safety poll only
    const b1 = k.app.stateCache.stats();
    out({
      case: 'poll model',
      screens: tokens.length,
      virtualMinutes: 10,
      polls304: polls,
      perPollCpuMs: r2(cpuTotal / polls),
      serverCpuPercentAtSteadyState: r2((cpuTotal / 20 / 30_000) * 100),
      livenessWritesInTenMinutes: writes,
      livenessWritesPerMin: r2(writes / 10),
      writesPerPoll: r2(writes / polls),
      buildsDuringQuiet: b1.builds - b0.builds,
      perPollLatencyMs: stats(lat),
    });
  });
});
