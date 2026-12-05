// Cost of the screen WebSocket (task 5.1b, ADR 0012): per-socket memory/timers, ping tick, fan-out,
// refetch burst, reconnect storm, unauthenticated flood, idle traffic. Server in this process
// (embedded test Postgres, real listening Fastify), 250..2000 real `ws` clients in a child process.
// Run: npx vitest run --config scripts/perf/vitest.perf.config.ts scripts/perf/ws-realtime.perf.ts
// Optional: PERF_OUT=<file> appends one JSON line per measurement; PERF_ONLY=<phase,phase> filters.
// Never part of `npm run check`; does not touch the e2e stack.
import { fork, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createPrisma } from '../../apps/server/src/db.js';
import { makeKit, type Kit } from '../../apps/server/src/screens/test-kit.js';

const counters = vi.hoisted(() => ({
  queries: 0,
  builds: 0,
  lookups: 0,
  inflight: 0,
  maxInflight: 0,
}));
vi.mock('../../apps/server/src/screens/player-state.js', async (orig) => {
  const actual = await orig<typeof import('../../apps/server/src/screens/player-state.js')>();
  return {
    ...actual,
    buildPlayerStateBody: (...a: Parameters<typeof actual.buildPlayerStateBody>) => {
      counters.builds++;
      return actual.buildPlayerStateBody(...a);
    },
  };
});
vi.mock('../../apps/server/src/auth/unscoped.js', async (orig) => {
  const actual = await orig<typeof import('../../apps/server/src/auth/unscoped.js')>();
  return {
    ...actual,
    unscopedAuthRepo: (db: Parameters<typeof actual.unscopedAuthRepo>[0]) => {
      const repo = actual.unscopedAuthRepo(db);
      return {
        ...repo,
        findScreenByTokenHash: async (h: string) => {
          counters.lookups++;
          counters.maxInflight = Math.max(counters.maxInflight, ++counters.inflight);
          try {
            return await repo.findScreenByTokenHash(h);
          } finally {
            counters.inflight--;
          }
        },
      };
    },
  };
});

// Every SQL statement that reaches the server (the pg client under the Prisma adapter).
const pgProto = pg.Client.prototype as unknown as { query: (...a: unknown[]) => unknown };
const origPgQuery = pgProto.query;
pgProto.query = function (this: unknown, ...a: unknown[]) {
  counters.queries++;
  return origPgQuery.apply(this, a);
};

setFlagsFromString('--expose-gc');
const gc = () => (runInNewContext('gc') as () => void)();
const only = process.env.PERF_ONLY?.split(',');
const want = (p: string) => !only || only.includes(p);
const out = (phase: string, o: object) => {
  const line = JSON.stringify({ phase, ...o });
  console.log('PERF ' + line);
  if (process.env.PERF_OUT) appendFileSync(process.env.PERF_OUT, line + '\n');
};
const r2 = (n: number) => +n.toFixed(2);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pct = (xs: number[], p: number) => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  return r2(s[Math.min(s.length - 1, Math.floor(s.length * p))]!);
};
const cpuMs = (a: NodeJS.CpuUsage) => {
  const d = process.cpuUsage(a);
  return r2((d.user + d.system) / 1000);
};
const waitUntil = async (cond: () => boolean | Promise<boolean>, ms: number, what: string) => {
  const until = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > until) throw new Error(`timeout: ${what}`);
    await sleep(25);
  }
};

// Log volume is part of the cost (production logs at info): count, never store.
const logs = { lines: 0, bytes: 0 };
const logStream = {
  write: (m: string) => {
    logs.lines++;
    logs.bytes += m.length;
  },
};

// ---- the client process -------------------------------------------------------------------
class Worker {
  private seq = 0;
  private waiting = new Map<number, (d: unknown) => void>();
  private child: ChildProcess;
  ready: Promise<void>;
  constructor() {
    this.child = fork(new URL('./ws-client-worker.mjs', import.meta.url).pathname);
    this.ready = new Promise((resolve) => {
      this.child.on('message', (m: { id: number; data: unknown }) => {
        if (m.id === 0) return resolve();
        this.waiting.get(m.id)?.(m.data);
        this.waiting.delete(m.id);
      });
    });
  }
  call<T = unknown>(cmd: string, args: object = {}): Promise<T> {
    const id = ++this.seq;
    return new Promise((resolve) => {
      this.waiting.set(id, resolve as (d: unknown) => void);
      this.child.send({ id, cmd, ...args });
    });
  }
  kill() {
    this.child.kill('SIGKILL');
  }
}
interface Report {
  codes: Record<string, number>;
  hellos: number;
  helloClients: number;
  helloAt: Record<string, number | null>;
  handshakeMs: Record<string, number | null>;
  authToHelloMs: Record<string, number | null>;
  changedMsgs: number;
  changedClients: number;
  changedAt: Record<string, number | null>;
  fetchCount: number;
  fetchStatus: Record<string, number>;
  fetchDoneAt: Record<string, number | null>;
  fetchMs: Record<string, number | null>;
  pings: number;
  pingTimes?: number[];
}

// ---- data ----------------------------------------------------------------------------------
const ORGS = 8;
const PER_ORG = 250;
const hours = ['08:00–14:00', '08:00–14:00', '', '10:00–16:00', ''];
interface Scr {
  token: string;
  org: number;
}
const screens: Scr[] = []; // index i: org = floor(i / 250)
const orgIds: string[] = [];
const extraOrgIds: string[] = [];
const floorIds: string[] = [];
const doctorIds: string[] = [];

let A: Kit; // relaxed IP limits, pool 30
let B: Kit; // the "restarted" process: relaxed IP limits, pool 10 (pg default)
let C: Kit | null = null; // default limits
let portA = 0;
let w: Worker;
const dbs: ReturnType<typeof createPrisma>[] = [];

async function listenOn(k: Kit, port: number): Promise<number> {
  await k.app.listen({ port, host: '127.0.0.1' });
  return (k.app.server.address() as AddressInfo).port;
}
// Real time everywhere: the throttles and admission windows of the server must run on wall time.
const realClock = { now: () => Date.now(), advance: () => undefined, set: () => undefined };
const relaxed = {
  perIpLive: 1_000_000,
  perIpPerMin: 1_000_000,
  perIpUnauth: 1_000_000,
};
const open = (k: Kit) => k.app.realtime.stats().sockets;
const urlOf = (port: number) => `ws://127.0.0.1:${port}/ws/player`;
const tokensOf = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, j) => ({ i: from + j, token: screens[from + j]!.token }));

async function connectRange(from: number, to: number, perBatch = 50, gapMs = 60) {
  const items = tokensOf(from, to).map((t, j) => ({ ...t, at: Math.floor(j / perBatch) * gapMs }));
  await w.call('open', { items });
}

const xacts = async (k: Kit) => (k, counters.queries);

beforeAll(async () => {
  w = new Worker();
  await w.ready;
  A = await makeKit({
    prefix: 'perf-ws',
    clock: realClock,
    logLevel: 'info',
    app: { logStream, realtime: { ws: relaxed } },
  });
  orgIds.push(A.ids.org);
  const org = A.ids.org;
  floorIds.push(await A.floor(1), await A.floor(2), await A.floor(3));
  await A.db.settings.create({
    data: {
      organizationId: org,
      langRotation: { langs: ['uk', 'en'], seconds: 15 },
      alerts: {},
      queue: {},
    },
  });
  await A.db.doctor.createMany({
    data: Array.from({ length: 200 }, (_, i) => ({
      organizationId: org,
      floorId: floorIds[i % 3]!,
      spec: `Спеціальність ${i % 25} лікар-терапевт`,
      name: `Прізвище${i} Імя Побатькові`,
      note: i % 4 === 0 ? 'Примітка про прийом' : '',
      cabinet: String(100 + i),
      hours,
      sortOrder: i,
    })),
  });
  doctorIds.push(
    ...(await A.db.doctor.findMany({ where: { organizationId: org }, select: { id: true } })).map(
      (d) => d.id,
    ),
  );
  for (let o = 1; o < ORGS; o++) {
    const row = await A.db.organization.create({ data: { name: `perf-ws extra ${o}` } });
    orgIds.push(row.id);
    extraOrgIds.push(row.id);
  }
  for (let o = 0; o < ORGS; o++) {
    const rows = Array.from({ length: PER_ORG }, (_, j) => {
      const token = 'st_' + createHash('sha256').update(`perf-ws-${o}-${j}`).digest('base64url');
      // org 0: floors 1..3 and "all floors" (4 cache keys); the others have no floors
      const floorId = o === 0 && j % 4 !== 3 ? floorIds[j % 4]! : null;
      screens.push({ token, org: o });
      return {
        organizationId: orgIds[o]!,
        name: `S${o}-${j}`,
        floorId,
        tokenHash: createHash('sha256').update(token).digest('hex'),
      };
    });
    await A.db.screen.createMany({ data: rows });
  }
  live = A;
  portA = await listenOn(A, 0);
  const poolDb = createPrisma(undefined, { poolMax: 10, maxWaitMs: 15_000 });
  dbs.push(poolDb);
  B = await makeKit({
    prefix: 'perf-ws',
    logLevel: 'info',
    shared: { db: poolDb, ids: A.ids },
    clock: realClock,
    app: { logStream, realtime: { ws: relaxed } },
  });
  await w.call('config', {
    cfg: { url: urlOf(portA), port: portA, reconnect: false, refetch: false },
  });
}, 600_000);

afterAll(async () => {
  await w.call('dropAll');
  w.kill();
  await C?.app.close();
  await B.app.close();
  for (const id of extraOrgIds) {
    await A.db.screen.deleteMany({ where: { organizationId: id } });
    await A.db.organization.deleteMany({ where: { id } });
  }
  const o = { organizationId: A.ids.org };
  await A.db.doctor.deleteMany({ where: o });
  await A.db.settings.deleteMany({ where: o });
  await A.db.screen.deleteMany({ where: o });
  await A.close();
  for (const d of dbs) await d.$disconnect();
}, 120_000);

const resources = () => {
  const m: Record<string, number> = {};
  for (const r of process.getActiveResourcesInfo()) m[r] = (m[r] ?? 0) + 1;
  return m;
};
const mem = () => {
  gc();
  gc();
  const u = process.memoryUsage();
  return { rss: u.rss, heap: u.heapUsed, external: u.external, ab: u.arrayBuffers };
};
const mb = (n: number) => r2(n / 1048576);

let base: ReturnType<typeof mem>;
const memAt: Record<number, ReturnType<typeof mem>> = {};
async function recordMem(n: number) {
  await sleep(1500);
  const m = mem();
  memAt[n] = m;
  const d = {
    rss: m.rss - base.rss,
    heap: m.heap - base.heap,
    ext: m.external - base.external,
    ab: m.ab - base.ab,
  };
  out('memory', {
    sockets: n,
    registry: A.app.realtime.stats(),
    deltaRssMB: mb(d.rss),
    deltaHeapMB: mb(d.heap),
    deltaExternalMB: mb(d.ext),
    perSocketRssKB: r2(d.rss / n / 1024),
    perSocketHeapKB: r2(d.heap / n / 1024),
    perSocketExternalKB: r2((d.ext + d.ab) / n / 1024),
    activeResources: resources(),
  });
}

async function writeDoctor(k: Kit, note: string) {
  const id = doctorIds[(Math.random() * doctorIds.length) | 0]!;
  const res = await k.call('PATCH', `/api/doctors/${id}`, 'admin', { note });
  expect(res.statusCode).toBe(200);
}

describe('ws realtime perf', () => {
  it('0. baseline', async () => {
    // Warm the pool, the JIT and the state cache once so the baseline holds a steady process.
    const t = screens[0]!.token;
    await Promise.all(
      Array.from({ length: 30 }, () =>
        A.player('GET', '/api/player/state', { token: t, headers: {} }),
      ),
    ).catch(() => undefined);
    base = mem();
    out('baseline', { rssMB: mb(base.rss), heapMB: mb(base.heap), resources: resources() });
    if (want('0')) {
      const c0 = process.cpuUsage();
      await sleep(20_000);
      out('idle-control-0-sockets', {
        windowS: 20,
        cpuMs: cpuMs(c0),
        cpuPercentOneCore: r2((cpuMs(c0) / 20_000) * 100),
      });
      // SQL statements of the token lookup itself (default strategy vs one JOIN)
      const sel = {
        id: true,
        organizationId: true,
        floorId: true,
        name: true,
        organization: { select: { deletedAt: true } },
      };
      const hash = createHash('sha256').update(screens[5]!.token).digest('hex');
      const q = counters.queries;
      await A.db.screen.findUnique({ where: { tokenHash: hash }, select: sel });
      out('lookup-sql', { statementsPerTokenLookup: counters.queries - q });
      // DB cost of one state request (auth lookup + liveness), 304s of one token and 200s of fresh tokens
      const tok = screens[0]!.token;
      await A.player('GET', '/api/player/state', { token: tok });
      const e = (await A.player('GET', '/api/player/state', { token: tok })).headers.etag as string;
      let x0 = await xacts(A);
      for (let i = 0; i < 100; i++)
        await A.player('GET', '/api/player/state', { token: tok, headers: { 'if-none-match': e } });
      const same = ((await xacts(A)) - x0) / 100;
      x0 = await xacts(A);
      for (let i = 1; i <= 100; i++)
        await A.player('GET', '/api/player/state', { token: screens[i]!.token });
      const fresh = ((await xacts(A)) - x0) / 100;
      out('state-request-db', {
        sqlPerRequestSameToken304: r2(same),
        sqlPerRequestFirstTouchOfNewTokens: r2(fresh),
      });
    }
  });

  it('A. 50 sockets: fan-out, e2e latency admin write -> changed -> refetched, builds, write storm', async () => {
    if (!want('A')) return;
    await w.call('config', { cfg: { refetch: true } });
    await connectRange(0, 50);
    await waitUntil(() => open(A) === 50, 20_000, '50 sockets');
    await sleep(1500); // initial fetches (etag)
    await w.call('config', { cfg: { refetch: false } });
    await fanOut(50, [0], 20);
    await w.call('config', { cfg: { refetch: true } });
    await runE2E(50, 8);
    await storm(50, 20, 5);
  });

  it('B. 200 sockets: e2e latency, builds', async () => {
    if (!want('A')) return;
    await connectRange(50, 200);
    await waitUntil(() => open(A) === 200, 20_000, '200 sockets');
    await sleep(2500);
    await runE2E(200, 8);
    await storm(200, 250, 8);
    await storm(200, 20, 5);
  });

  it('C. 250 sockets (the organization cap): fan-out, memory', async () => {
    if (!want('A') && !want('C')) return;
    await w.call('config', { cfg: { refetch: false } });
    const from = open(A);
    await connectRange(from, 250);
    await waitUntil(() => open(A) === 250, 20_000, '250 sockets');
    await fanOut(250, [0], 20);
    // the 251st screen of org 0 is refused at the cap; replacing keeps working (not measured here)
    await recordMem(250);
  });

  it('D. 1000 sockets: memory', async () => {
    if (!want('D')) return;
    await connectRange(250, 1000, 100, 100);
    await waitUntil(() => open(A) === 1000, 60_000, '1000 sockets');
    await recordMem(1000);
  });

  it('E. 2000 sockets: memory, timers, ping tick, idle traffic, fan-out', async () => {
    if (!want('D')) return;
    await connectRange(1000, 2000, 100, 100);
    await waitUntil(() => open(A) === 2000, 90_000, '2000 sockets');
    await recordMem(2000);
    await fanOut(2000, [0, 1, 2, 3, 4, 5, 6, 7], 20);
    const pre: number[] = [];
    for (let r = 0; r < 10; r++) {
      pre.push(preSerialisedFanOut().ms);
      await sleep(100);
    }
    const stringify = process.hrtime.bigint();
    for (let r = 0; r < 2000; r++) JSON.stringify({ type: 'changed', version: r });
    out('fanout-preserialised', {
      sockets: 2000,
      rawSendLoopMsMedian: pct(pre, 0.5),
      stringify2000Ms: r2(Number(process.hrtime.bigint() - stringify) / 1e6),
    });
    await idleWindow(70_000);
  });

  // ---- reconnect storms --------------------------------------------------------------------
  it('F. reconnect storm after a restart (client backoff model, downtime 2 s)', async () => {
    if (!want('F')) return;
    await w.call('dropAll');
    await waitUntil(() => open(A) === 0, 30_000, 'drained');
    await restartCycle(250, { model: true, downtimeMs: 2000 });
    await restartCycle(1000, { model: true, downtimeMs: 2000 });
    await restartCycle(250, { model: true, downtimeMs: 2000, refetch: true });
  });

  it('G. pessimistic storm: every client dials at the same instant (no jitter)', async () => {
    if (!want('G')) return;
    await restartCycle(250, { model: false, downtimeMs: 300 });
    await restartCycle(1000, { model: false, downtimeMs: 300 });
    await restartCycle(1000, { model: false, downtimeMs: 300, refetch: true });
  });

  it('H. one hospital NAT (one IP) with the default limits', async () => {
    if (!want('H')) return;
    await natScenarios();
  });

  it('I. unauthenticated flood: cost per rejected handshake', async () => {
    if (!want('I')) return;
    await floodScenarios();
  });
});

// ---- scenarios -----------------------------------------------------------------------------
let live: Kit;

async function fanOut(n: number, orgs: number[], rounds: number) {
  const reg = live.app.realtime;
  const syncMs: number[] = [];
  const cpu: number[] = [];
  const recv = {
    min: [] as number[],
    p50: [] as number[],
    p99: [] as number[],
    max: [] as number[],
  };
  let ver = 1_000_000;
  for (let r = 0; r < rounds + 2; r++) {
    await w.call('reset');
    const t0 = Date.now();
    const c0 = process.cpuUsage();
    const h0 = process.hrtime.bigint();
    for (const o of orgs) reg.publish(orgIds[o]!, ++ver);
    const dt = Number(process.hrtime.bigint() - h0) / 1e6;
    await waitUntil(
      async () => (await w.call<Report>('report')).changedMsgs >= n,
      10_000,
      'changed',
    );
    const rep = await w.call<Report>('report', { t0 });
    if (r < 2) continue; // warm-up rounds
    syncMs.push(dt);
    cpu.push(cpuMs(c0));
    recv.min.push(rep.changedAt.min!);
    recv.p50.push(rep.changedAt.p50!);
    recv.p99.push(rep.changedAt.p99!);
    recv.max.push(rep.changedAt.max!);
    await sleep(60);
  }
  out('fanout', {
    sockets: n,
    orgs: orgs.length,
    syncPublishMs: { p50: pct(syncMs, 0.5), max: pct(syncMs, 1) },
    perSocketUs: r2(((pct(syncMs, 0.5) ?? 0) * 1000) / n),
    cpuMsIncludingDelivery: { p50: pct(cpu, 0.5), max: pct(cpu, 1) },
    receivedAfterPublishMs: {
      first: pct(recv.min, 0.5),
      p50: pct(recv.p50, 0.5),
      p99: pct(recv.p99, 0.5),
      lastMax: pct(recv.max, 1),
    },
  });
}

/** The same `changed` written with a pre-serialised string straight to every server socket (no registry). */
function preSerialisedFanOut(): { ms: number; n: number } {
  const msg = JSON.stringify({ type: 'changed', version: 7 });
  const h = process.hrtime.bigint();
  let n = 0;
  for (const c of live.app.websocketServer.clients) {
    c.send(msg);
    n++;
  }
  return { ms: Number(process.hrtime.bigint() - h) / 1e6, n };
}

async function runE2E(n: number, samples: number) {
  const lat = {
    changed50: [] as number[],
    changedMax: [] as number[],
    done50: [] as number[],
    done99: [] as number[],
    doneMax: [] as number[],
    fetchP99: [] as number[],
  };
  let builds = 0;
  let tx = 0;
  let non200 = 0;
  let fetches = 0;
  for (let s = 0; s < samples; s++) {
    await w.call('reset');
    const b0 = counters.builds;
    const x0 = await xacts(A);
    const t0 = Date.now();
    await writeDoctor(A, `n${s}-${t0}`);
    await waitUntil(
      async () => (await w.call<Report>('report')).fetchCount >= n,
      15_000,
      'refetch',
    );
    const rep = await w.call<Report>('report', { t0 });
    await sleep(100);
    const x1 = await xacts(A);
    lat.changed50.push(rep.changedAt.p50!);
    lat.changedMax.push(rep.changedAt.max!);
    lat.done50.push(rep.fetchDoneAt.p50!);
    lat.done99.push(rep.fetchDoneAt.p99!);
    lat.doneMax.push(rep.fetchDoneAt.max!);
    lat.fetchP99.push(rep.fetchMs.p99!);
    builds += counters.builds - b0;
    tx += x1 - x0;
    fetches += rep.fetchCount;
    non200 += Object.entries(rep.fetchStatus)
      .filter(([k]) => k !== '200')
      .reduce((a, [, v]) => a + v, 0);
    await sleep(400);
  }
  out('e2e', {
    screens: n,
    samples,
    changedReceivedMs: { p50: pct(lat.changed50, 0.5), maxOfMax: pct(lat.changedMax, 1) },
    refetchedDoneMs: {
      p50: pct(lat.done50, 0.5),
      p99: pct(lat.done99, 0.5),
      maxOfMax: pct(lat.doneMax, 1),
    },
    stateFetchClientMsP99_median: pct(lat.fetchP99, 0.5),
    stateFetchClientMsP99_max: pct(lat.fetchP99, 1),
    buildsPerWrite: r2(builds / samples),
    cacheKeys: n >= 4 ? 4 : n,
    sqlStatementsPerWriteAndRefetchBurst: r2(tx / samples),
    non200Responses: non200,
    fetches,
  });
}

async function storm(n: number, intervalMs: number, seconds: number) {
  // 5 s of continuous writes every 20 ms (250 writes): publishes are coalesced (debounce 250 ms, max wait 1 s).
  await w.call('reset');
  const reg = A.app.realtime;
  let publishes = 0;
  const orig = reg.publish;
  reg.publish = (o: string, v: number) => {
    publishes++;
    orig(o, v);
  };
  const b0 = counters.builds;
  const q0 = counters.queries;
  const c0 = process.cpuUsage();
  const t0 = Date.now();
  let writes = 0;
  while (Date.now() - t0 < seconds * 1000) {
    const t = Date.now();
    await writeDoctor(A, `storm-${writes}`);
    writes++;
    await sleep(Math.max(0, intervalMs - (Date.now() - t)));
  }
  await sleep(1500);
  reg.publish = orig;
  const rep = await w.call<Report>('report', { t0 });
  out('write-storm', {
    sockets: n,
    writes,
    writeEveryMs: intervalMs,
    seconds,
    publishes,
    changedPerSocket: r2(rep.changedMsgs / n),
    refetches: rep.fetchCount,
    builds: counters.builds - b0,
    buildsPerPublish: r2((counters.builds - b0) / Math.max(1, publishes)),
    serverCpuMs: cpuMs(c0),
    serverCpuPercentOneCore: r2((cpuMs(c0) / ((seconds + 1.5) * 1000)) * 100),
    sqlStatements: counters.queries - q0,
    fetchMsP99: rep.fetchMs.p99,
    fetchStatus: rep.fetchStatus,
  });
}

async function idleWindow(ms: number) {
  let drift = 0;
  let last = performance.now();
  const probe = setInterval(() => {
    const t = performance.now();
    drift = Math.max(drift, t - last - 20);
    last = t;
  }, 20);
  const reg = A.app.realtime;
  const sweeps: number[] = [];
  const origSweep = reg.sweep;
  reg.sweep = () => {
    const h = process.hrtime.bigint();
    origSweep();
    sweeps.push(Number(process.hrtime.bigint() - h) / 1e6);
  };
  const clients = [...A.app.websocketServer.clients] as unknown as {
    _socket?: { bytesWritten: number; bytesRead: number };
  }[];
  const sumBytes = () =>
    clients.reduce(
      (a, c) =>
        [a[0]! + (c._socket?.bytesWritten ?? 0), a[1]! + (c._socket?.bytesRead ?? 0)] as [
          number,
          number,
        ],
      [0, 0] as [number, number],
    );
  await w.call('reset');
  const wc0 = await w.call<NodeJS.CpuUsage>('cpu');
  const sb0 = sumBytes();
  const handles0 = resources();
  const c0 = process.cpuUsage();
  const t0 = Date.now();
  await sleep(ms);
  clearInterval(probe);
  const wallMs = Date.now() - t0;
  const cpu = cpuMs(c0);
  const sb1 = sumBytes();
  const wc1 = await w.call<NodeJS.CpuUsage>('cpu');
  const rep = await w.call<Report>('report', { t0, pingTimes: true });
  reg.sweep = origSweep;
  // spread of one tick at the clients: group pings into ticks by gaps > 5 s
  const times = [...(rep.pingTimes ?? [])].sort((a, b) => a - b);
  const ticks: number[][] = [];
  for (const t of times) {
    const last = ticks.at(-1);
    if (last && t - last.at(-1)! < 5000) last.push(t);
    else ticks.push([t]);
  }
  const clientCpuMs = (wc1.user + wc1.system - wc0.user - wc0.system) / 1000;
  out('idle-2000', {
    windowS: r2(wallMs / 1000),
    sockets: open(A),
    serverCpuMs: cpu,
    serverCpuPercentOneCore: r2((cpu / wallMs) * 100),
    maxTimerDriftMs: r2(drift),
    sweepCallMs: sweeps.map(r2),
    pingTicks: ticks.map((t) => ({ pings: t.length, clientSpreadMs: t.at(-1)! - t[0]! })),
    wireBytesServerToClientsPerMin: r2(((sb1[0] - sb0[0]) / wallMs) * 60_000),
    wireBytesClientsToServerPerMin: r2(((sb1[1] - sb0[1]) / wallMs) * 60_000),
    bytesPerSocketPerMin: r2((((sb1[0] - sb0[0] + (sb1[1] - sb0[1])) / wallMs) * 60_000) / 2000),
    clientProcessCpuMsFor2000: r2(clientCpuMs),
    clientCpuUsPerSocketPerMin: r2(((clientCpuMs * 1000) / 2000) * (60_000 / wallMs)),
    resourcesBefore: handles0,
    resourcesAfter: resources(),
    logLinesDuringIdle: logs.lines,
  });
}

async function restartCycle(
  n: number,
  o: { model: boolean; downtimeMs: number; refetch?: boolean },
) {
  // A is the "old process", a fresh app on the same database is the "new process" (empty
  // KnownTokens, empty registry, pool of 10). The clients' sockets are cut abruptly (no close frame).
  const oldK = live;
  await w.call('dropAll');
  await waitUntil(() => open(oldK) === 0, 30_000, 'drained');
  await w.call('config', { cfg: { reconnect: o.model, refetch: false, refetchOnHello: false } });
  await connectRange(0, n, 100, 20);
  await waitUntil(() => open(oldK) === n, 60_000, `${n} sockets`);
  await sleep(1000);
  await w.call('config', { cfg: { refetchOnHello: o.refetch ?? false } });
  const next = await freshKit();
  // ---- crash
  const t0 = Date.now();
  for (const c of oldK.app.websocketServer.clients) c.terminate();
  await oldK.app.close();
  await w.call('reset');
  counters.lookups = 0;
  counters.maxInflight = 0;
  counters.queries = 0;
  counters.builds = 0;
  logs.lines = 0;
  logs.bytes = 0;
  const lag = monitorEventLoopDelay({ resolution: 1 });
  const c0 = process.cpuUsage();
  const m0 = process.memoryUsage().rss;
  await sleep(o.downtimeMs);
  const tUp = Date.now();
  lag.enable();
  await listenOn(next, portA);
  live = next;
  if (!o.model) {
    // all at once: the same instant, no jitter
    await w.call('config', { cfg: { reconnect: false } });
    await w.call('open', { items: tokensOf(0, n).map((t) => ({ ...t, at: 0 })) });
  }
  await waitUntil(() => open(next) === n, 120_000, `recovery of ${n}`).catch(() => undefined);
  const recoverMs = Date.now() - tUp;
  if (o.refetch)
    await waitUntil(
      async () => (await w.call<Report>('report')).fetchCount >= n,
      30_000,
      'refetch',
    ).catch(() => undefined);
  const refetchedMs = Date.now() - tUp;
  await sleep(500);
  lag.disable();
  const rep = await w.call<Report>('report', { t0: tUp });
  const cpu = cpuMs(c0);
  const reachedAt = rep.helloAt;
  out('reconnect', {
    sockets: n,
    mode: o.model ? 'backoff-model (first retry 1-5 s, then full jitter)' : 'all-at-once',
    downtimeMs: o.downtimeMs,
    recovered: open(next),
    timeToFullRecoveryMsAfterServerUp: recoverMs,
    helloAtMsAfterServerUp: reachedAt,
    clientCloseCodesSeen: rep.codes,
    handshakeMs: rep.handshakeMs,
    authOpenToHelloMs: rep.authToHelloMs,
    refetchOnHello: o.refetch ?? false,
    timeUntilAllRefetchedMsAfterServerUp: o.refetch ? refetchedMs : null,
    sqlStatements: counters.queries,
    stateBuilds: counters.builds,
    stateFetches: rep.fetchCount,
    stateFetchStatus: rep.fetchStatus,
    stateFetchMs: rep.fetchMs,
    dbLookups: counters.lookups,
    lookupsPerSocket: r2(counters.lookups / n),
    maxConcurrentLookups: counters.maxInflight,
    serverCpuMsTotal: cpu,
    serverCpuMsPerSocket: r2(cpu / n),
    eventLoopLagMs: {
      mean: r2(lag.mean / 1e6),
      p99: r2(lag.percentile(99) / 1e6),
      max: r2(lag.max / 1e6),
    },
    rssDeltaMB: mb(process.memoryUsage().rss - m0),
    registryAfter: next.app.realtime.stats(),
    activeResourcesAfter: resources(),
    logLines: logs.lines,
    logBytesPerSocket: r2(logs.bytes / n),
    unauthRefused: rep.codes['http429'] ?? 0,
    tokenThrottled4429: rep.codes['4429'] ?? 0,
    tHandshakeStartAfterCrashMs: tUp - t0,
  });
  await w.call('config', { cfg: { reconnect: false } });
}

async function freshKit(): Promise<Kit> {
  // a new "process": new app, same database/organizations, the pg-default pool of 10
  B = await makeKit({
    prefix: 'perf-ws',
    logLevel: 'info',
    shared: { db: dbs[0]!, ids: A.ids },
    clock: realClock,
    app: { logStream, realtime: { ws: relaxed } },
  });
  return B;
}

/** Production default limits, ONE client address (the hospital NAT), a fresh process each time. */
async function newNat(limits: object = {}): Promise<Kit> {
  await C?.app.close();
  C = await makeKit({
    prefix: 'perf-ws',
    logLevel: 'info',
    shared: { db: dbs[0]!, ids: A.ids },
    clock: realClock,
    app: { logStream, ...(Object.keys(limits).length ? { realtime: { ws: limits } } : {}) },
  });
  await listenOn(C, 0);
  return C;
}

async function natScenarios() {
  const k = live;
  await w.call('dropAll');
  await waitUntil(() => open(k) === 0, 30_000, 'drained');
  const run = async (n: number, label: string, spreadMs: number, limits: object = {}) => {
    const nat = await newNat(limits);
    const port = (nat.app.server.address() as AddressInfo).port;
    await w.call('config', { cfg: { url: urlOf(port), port, reconnect: false, refetch: false } });
    await w.call('reset');
    const gap = spreadMs / n;
    await w.call('open', {
      items: tokensOf(0, n).map((t, j) => ({ ...t, at: Math.floor(j * gap) })),
    });
    await sleep(spreadMs + 4000);
    const rep = await w.call<Report>('report');
    out('nat-default-limits', {
      scenario: label,
      limitsOverridden: limits,
      screensBehindOneIp: n,
      accepted: rep.helloClients,
      refused: rep.codes,
      registered: open(nat),
    });
    await w.call('dropAll');
    await waitUntil(() => open(nat) === 0, 30_000, 'drained');
  };
  await run(50, '50 screens, connected over 5 s', 5000);
  await run(100, '100 screens, connected over 10 s', 10_000);
  await run(200, '200 screens (ADR upper bound), connected over 20 s', 20_000);
  await run(200, '200 screens, all within 2 s (post-restart herd of one clinic)', 2000);
  // the same herd with the live cap lifted: which of the other per-IP limits bites next?
  await run(200, 'live cap lifted, 200 screens within 2 s', 2000, { perIpLive: 1000 });
  await run(200, 'live cap lifted, 200 screens within 20 s', 20_000, { perIpLive: 1000 });
  await run(200, 'live and attempts caps lifted, 200 within 2 s (unauth cap 10 only)', 2000, {
    perIpLive: 1000,
    perIpPerMin: 1000,
  });
}

async function floodScenarios() {
  let nat = await newNat();
  let port = (nat.app.server.address() as AddressInfo).port;
  const flood = (
    label: string,
    n: number,
    headers: Record<string, string>,
    concurrency: number,
    path = '/ws/player',
  ) =>
    new Promise<void>((resolve) => {
      let sent = 0;
      let done = 0;
      const status: Record<string, number> = {};
      const l0 = logs.lines;
      const lb0 = logs.bytes;
      const c0 = process.cpuUsage();
      const t0 = Date.now();
      const lag = monitorEventLoopDelay({ resolution: 1 });
      lag.enable();
      const finish = () => {
        lag.disable();
        const cpu = cpuMs(c0);
        out('flood', {
          label,
          attempts: n,
          statuses: status,
          wallMs: Date.now() - t0,
          serverCpuMs: cpu,
          cpuUsPerAttempt: r2((cpu * 1000) / n),
          logLinesPerAttempt: r2((logs.lines - l0) / n),
          logBytesPerAttempt: r2((logs.bytes - lb0) / n),
          eventLoopLagMsP99: r2(lag.percentile(99) / 1e6),
          openServerSockets: nat.app.websocketServer.clients.size,
        });
        resolve();
      };
      const next = () => {
        if (sent >= n) return;
        sent++;
        const req = httpRequest({
          host: '127.0.0.1',
          port,
          path,
          headers:
            path === '/ws/player'
              ? {
                  Connection: 'Upgrade',
                  Upgrade: 'websocket',
                  'Sec-WebSocket-Version': '13',
                  'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
                  ...headers,
                }
              : headers,
          agent: false,
        });
        const end = (s: string) => {
          status[s] = (status[s] ?? 0) + 1;
          if (++done === n) finish();
          else next();
        };
        req.on('response', (res) => {
          res.resume();
          res.on('end', () => end(String(res.statusCode)));
        });
        req.on('upgrade', (_res, socket) => {
          socket.destroy();
          end('101');
        });
        req.on('error', () => end('error'));
        req.end();
      };
      for (let i = 0; i < concurrency; i++) next();
    });
  // the app's own 404 (Fastify routing + error handler + request log), the floor for any refusal
  await flood(
    'GET unknown /api path -> 404 (same app, no websocket)',
    3000,
    {},
    50,
    '/api/nothing-here',
  );
  nat = await newNat();
  port = (nat.app.server.address() as AddressInfo).port;
  // foreign Origin: refused before the limiter (no state, no counters)
  await flood(
    '403 foreign Origin (before the limiter)',
    3000,
    { Origin: 'https://evil.example' },
    50,
  );
  nat = await newNat();
  port = (nat.app.server.address() as AddressInfo).port;
  // plain: the first 120 attempts of the IP pass (101 then dropped by the client), the rest is 429
  await flood('no Origin, one IP: 120/min limiter then 429', 3000, {}, 50);
  // a server that does nothing at all with the request, for the floor of the Node http stack
  const nothing = createServer((_q, s) => s.end('x'));
  await new Promise<void>((r) => nothing.listen(0, '127.0.0.1', () => r()));
  const np = (nothing.address() as AddressInfo).port;
  const c0 = process.cpuUsage();
  await Promise.all(
    Array.from({ length: 50 }, async () => {
      for (let i = 0; i < 60; i++)
        await new Promise<void>((res) => {
          const q = httpRequest({ host: '127.0.0.1', port: np, agent: false }, (r) => {
            r.resume();
            r.on('end', () => res());
          });
          q.on('error', () => res());
          q.end();
        });
    }),
  );
  out('flood-floor', {
    label: 'plain node http 200 (client+server in this process)',
    attempts: 3000,
    cpuUsPerRequest: r2((cpuMs(c0) * 1000) / 3000),
  });
  nothing.close();
  nat = await newNat();
  port = (nat.app.server.address() as AddressInfo).port;
  // bad tokens through real sockets: per-IP limiter 120/min, unknown-token budget 60/min, DB lookups
  counters.lookups = 0;
  await w.call('config', { cfg: { url: urlOf(port), port, reconnect: false, refetch: false } });
  await w.call('reset');
  const bad = Array.from({ length: 200 }, (_, i) => ({
    i: 10_000 + i,
    token: 'st_' + createHash('sha256').update(`nobody-${i}`).digest('base64url'),
    at: i * 10,
  }));
  await w.call('open', { items: bad });
  await sleep(6000);
  const rep = await w.call<Report>('report');
  out('flood-bad-token', { attempts: 200, closeCodes: rep.codes, dbLookups: counters.lookups });
  await w.call('dropAll');
}
