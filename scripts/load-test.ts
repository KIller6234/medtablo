// Load test of task 9.1: N screens of ONE hospital (all behind one address, like a NAT) that run
// the REAL player session (pairing, /api/player/state with ETag, /ws/player, heartbeat) while an
// admin edits data and runs a test alert.
//
//   npm run load:test                      20 screens, 3 minutes, own isolated production server
//   npm run load:test -- --screens=30 --duration=60 --outage=35
//   LOAD_ADMIN_PASSWORD=... npm run load:test -- --target=http://127.0.0.1:3000
//
// With --target the server is not restarted; created screens are deleted and edits undone (a failed
// undo fails the run). A non-local target is refused unless --allow-remote is given, and must be
// https. Exit code 1 = a check failed, 130 = interrupted. The verdict rules are in load/lib.ts.
import type { PlayerState } from '@medtablo/shared';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';
import { createApi } from '../apps/player/src/session/api.js';
import { createPlayerSession, type SessionSnapshot } from '../apps/player/src/session/session.js';
import { createTokenStore } from '../apps/player/src/session/storage.js';
import {
  delivered,
  once,
  parseArgs,
  runUndo,
  summarize,
  unexpectedCalls,
  unexpectedDrops,
  type CallRecord,
  type Phase,
} from './load/lib.js';
import { startLoadStack, type LoadStack } from './load/stack.js';

const DEADLINE_MS = 5_000;
const EDIT_EVERY_MS = 7_000;

let phase: Phase = 'pairing';

const calls: (CallRecord & { path: string; ms: number })[] = [];
const drops: { screen: string; code: number; phase: Phase }[] = [];
const refusedUpgrades: { screen: string; status: number; phase: Phase }[] = [];
const failures: string[] = [];
const say = (s: string) => console.log(s);
const check = (ok: boolean, what: string) => {
  say(`  ${ok ? 'OK  ' : 'FAIL'} ${what}`);
  if (!ok) failures.push(what);
};
/** SIGINT / SIGTERM: every wait ends at once and the run goes to its teardown. */
const abort = new AbortController();
const sleep = (ms: number) => delay(ms, undefined, { signal: abort.signal });

async function until(what: string, ms: number, done: () => boolean): Promise<boolean> {
  const end = Date.now() + ms;
  while (!done()) {
    if (Date.now() > end) {
      say(`  timeout: ${what}`);
      return false;
    }
    await sleep(20);
  }
  return true;
}

interface Screen {
  name: string;
  /** null = the screen shows every floor. */
  floor: number | null;
  store: ReturnType<typeof createTokenStore>;
  session: ReturnType<typeof createPlayerSession> | null;
  snap: SessionSnapshot | null;
  id?: string;
  socketUp: boolean;
  /** When the current socket was authenticated (`hello`). */
  helloAt: number;
  onSnap: Set<() => void>;
}

function boot(s: Screen, base: string): void {
  const wsUrl = `${base.replace(/^http/, 'ws')}/ws/player`;
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = String(input);
    const headers = new Headers(init?.headers);
    // A browser sends Origin on a same-origin POST (the server checks it).
    if (init?.method === 'POST') headers.set('origin', base);
    const t0 = performance.now();
    const startedIn = phase;
    const record = (status: number) =>
      calls.push({ path, status, ms: performance.now() - t0, startedIn, endedIn: phase });
    try {
      const res = await fetch(`${base}${path}`, { ...init, headers, redirect: 'error' });
      const body = await res.arrayBuffer();
      record(res.status);
      return new Response(res.status === 304 || res.status === 204 ? null : body, {
        status: res.status,
        headers: res.headers,
      });
    } catch (err) {
      record(0);
      throw err;
    }
  };
  s.session = createPlayerSession({
    api: createApi(fetchImpl),
    store: s.store,
    wsUrl,
    env: null,
    cache: null,
    makeSocket: (u) => {
      const ws = new WebSocket(u, { origin: base });
      let up = false;
      ws.on('error', () => {});
      ws.on('unexpected-response', (_req, res) => {
        refusedUpgrades.push({ screen: s.name, status: res.statusCode ?? 0, phase });
        ws.terminate();
      });
      ws.on('message', (d: Buffer) => {
        if (!up && d.toString().includes('"hello"')) {
          up = true;
          s.socketUp = true;
          s.helloAt = Date.now();
        }
      });
      // Every close counts: in the quiet phases there must be none, whoever started it (the
      // player itself closes only on `stop()` or when its watchdog gives a silent socket up).
      // Wrapping `ws.close` cannot tell them apart: `ws` calls it to answer a server's close.
      ws.on('close', (code) => {
        if (up) s.socketUp = false;
        drops.push({ screen: s.name, code, phase });
      });
      return ws as unknown as ReturnType<
        NonNullable<Parameters<typeof createPlayerSession>[0]['makeSocket']>
      >;
    },
  });
  s.session.subscribe((snap) => {
    s.snap = snap;
    for (const fn of s.onSnap) fn();
  });
  s.session.start();
}

function createAdmin(base: string) {
  let cookie = '';
  const request = async (method: string, path: string, body?: unknown): Promise<unknown> => {
    // After an interrupt only the teardown may still change things.
    if (phase !== 'teardown') abort.signal.throwIfAborted();
    const t0 = performance.now();
    const startedIn = phase;
    const res = await fetch(`${base}${path}`, {
      method,
      redirect: 'error',
      headers: {
        origin: base,
        ...(cookie ? { cookie } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    calls.push({
      path: `admin ${path}`,
      status: res.status,
      ms: performance.now() - t0,
      startedIn,
      endedIn: phase,
    });
    // Undoing 20 screens can meet the admin write limit: wait it out rather than leave them behind.
    if (res.status === 429 && phase === 'teardown') {
      await delay(Number(res.headers.get('retry-after') ?? 60) * 1000);
      return request(method, path, body);
    }
    if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${text}`);
    const set = res.headers.getSetCookie()[0];
    if (set) cookie = set.split(';')[0]!;
    return (text ? JSON.parse(text) : null) as unknown;
  };
  return request;
}

interface Delivery {
  kind: string;
  expected: number;
  got: number;
  ms: number[];
}
const deliveries: Delivery[] = [];

/** Makes a change and times how long each screen concerned needs to hold it. */
async function deliver(
  kind: string,
  targets: Screen[],
  shows: (state: PlayerState, s: Screen) => boolean,
  change: () => Promise<unknown>,
): Promise<void> {
  const d: Delivery = { kind, expected: targets.length, got: 0, ms: [] };
  deliveries.push(d);
  const seen = new Set<Screen>();
  let t0 = 0;
  const watch = targets.map((s) => {
    const fn = () => {
      if (t0 === 0 || seen.has(s) || !s.snap?.state || !shows(s.snap.state, s)) return;
      seen.add(s);
      d.ms.push(performance.now() - t0);
    };
    s.onSnap.add(fn);
    return () => s.onSnap.delete(fn);
  });
  try {
    t0 = performance.now();
    await change();
    await until(kind, DEADLINE_MS * 3, () => seen.size === targets.length);
  } finally {
    for (const off of watch) off();
  }
  d.got = seen.size;
  const sum = summarize(d.ms);
  check(
    delivered(d.expected, d.got, sum.max, DEADLINE_MS),
    `${kind}: ${d.got}/${d.expected} screens, p50 ${sum.p50} ms, max ${sum.max} ms`,
  );
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const targetPassword = process.env.LOAD_ADMIN_PASSWORD;
  if (args.target && !targetPassword)
    throw new Error('--target needs LOAD_ADMIN_PASSWORD in the environment');

  let stack: LoadStack | null = null;
  const screens: Screen[] = [];
  const memory: { mb: number; phase: Phase }[] = [];
  let sampler: NodeJS.Timeout | null = null;
  const undo: { what: string; run: () => Promise<unknown> }[] = [];
  const teardown = once(async () => {
    phase = 'teardown';
    if (sampler) clearInterval(sampler);
    for (const s of screens) s.session?.stop();
    for (const f of await runUndo(undo)) check(false, `undo failed, fix by hand: ${f}`);
    await stack?.stop();
  });
  // embedded-postgres exits the process from its own signal hooks, before our teardown is done:
  // load it first, then take the signals over. A second Ctrl+C does not cut the teardown short.
  if (!args.target) await import('embedded-postgres');
  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    process.removeAllListeners(sig);
    process.on(sig, () => {
      say(`\n${sig}: stopping`);
      abort.abort();
    });
  }

  try {
    if (!args.target) stack = await startLoadStack();
    abort.signal.throwIfAborted();
    const base = args.target ?? stack!.url;
    const password = targetPassword && args.target ? targetPassword : stack!.password;
    say(`target ${base} (${stack ? 'isolated production build' : 'external'})`);
    const idleMb = stack?.rssMb() ?? null;
    sampler = setInterval(() => {
      const mb = stack?.rssMb();
      if (mb) memory.push({ mb, phase });
    }, 500);

    const admin = createAdmin(base);
    await admin('POST', '/api/auth/login', {
      login: process.env.LOAD_ADMIN_LOGIN ?? 'admin',
      password,
    });
    type Floor = { id: string; number: number; shelter: string };
    type Doctor = { id: string; cabinet: string; floorId: string | null };
    const floors = ((await admin('GET', '/api/floors')) as { items: Floor[] }).items;
    const doctors = ((await admin('GET', '/api/doctors')) as { items: Doctor[] }).items;
    const org = (await admin('GET', '/api/organization')) as { name: string; subtitle: string };
    const doctor = doctors.find((d) => d.floorId);
    const floor = floors.find((f) => f.id === doctor?.floorId);
    if (!doctor || !floor) throw new Error('the target needs floors and doctors (demo seed)');

    // ---- all screens are switched on at the same moment, unpaired
    say(`\n[1] ${args.screens} screens power on at once and are paired`);
    // Bindings: each floor in turn, then "all floors".
    const bindings: (Floor | null)[] = [...floors, null];
    for (let i = 0; i < args.screens; i++) {
      screens.push({
        name: `load-${String(i + 1).padStart(2, '0')}`,
        floor: bindings[i % bindings.length]?.number ?? null,
        store: createTokenStore(null),
        session: null,
        snap: null,
        socketUp: false,
        helloAt: 0,
        onSnap: new Set(),
      });
    }
    const t0 = Date.now();
    for (const s of screens) boot(s, base);
    const coded = await until('pairing codes', 90_000, () =>
      screens.every((s) => s.snap?.code != null),
    );
    check(coded, `every screen shows a code (after ${Date.now() - t0} ms)`);
    for (const s of screens) {
      if (!s.snap?.code) continue;
      const res = (await admin('POST', '/api/screens/pair', {
        code: s.snap.code,
        name: s.name,
        floorId: floors.find((f) => f.number === s.floor)?.id ?? null,
      })) as { id: string };
      s.id = res.id;
      if (args.target)
        undo.push({
          what: `delete screen ${s.name}`,
          run: () => admin('DELETE', `/api/screens/${res.id}`),
        });
    }
    const live = () => screens.filter((s) => s.snap?.state && s.socketUp).length;
    await until('boards', 60_000, () => live() === screens.length);
    check(
      live() === screens.length,
      `boards with state and socket: ${live()}/${screens.length} (${Date.now() - t0} ms)`,
    );

    // ---- steady state: edits and a test alert
    phase = 'steady';
    say(`\n[2] ${args.durationSec} s of admin changes and a test alert`);
    const onFloor = screens.filter((s) => s.floor === floor.number);
    const seesFloor = screens.filter((s) => s.floor === floor.number || s.floor === null);
    let n = 0;
    const editSubtitle = (kind = 'organization subtitle') => {
      const subtitle = `Навантаження ${++n}`;
      return deliver(
        kind,
        screens,
        (st) => st.organization.subtitle === subtitle,
        () => admin('PUT', '/api/organization', { name: org.name, subtitle }),
      );
    };
    const edits = [
      () => editSubtitle(),
      () => {
        const cabinet = `9${++n}`;
        return deliver(
          'doctor cabinet',
          seesFloor,
          (st) => st.doctors.some((d) => d.cabinet === cabinet),
          () => admin('PATCH', `/api/doctors/${doctor.id}`, { cabinet }),
        );
      },
      () => {
        const shelter = `Укриття: підвал, вхід ${++n}`;
        return deliver(
          'floor shelter',
          onFloor,
          (st) => st.floor?.shelter === shelter,
          () => admin('PATCH', `/api/floors/${floor.id}`, { shelter }),
        );
      },
    ];
    if (args.target) {
      undo.push(
        {
          what: 'organization subtitle',
          run: () => admin('PUT', '/api/organization', { name: org.name, subtitle: org.subtitle }),
        },
        {
          what: 'doctor cabinet',
          run: () => admin('PATCH', `/api/doctors/${doctor.id}`, { cabinet: doctor.cabinet }),
        },
        {
          what: 'floor shelter',
          run: () => admin('PATCH', `/api/floors/${floor.id}`, { shelter: floor.shelter }),
        },
      );
    }
    let next = 0;
    const edit = () => edits[next++ % edits.length]!();
    const editFor = async (ms: number) => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        await edit();
        await sleep(Math.min(EDIT_EVERY_MS, Math.max(0, end - Date.now())));
      }
    };
    const testAlert = (mode: 'yellow' | 'red') =>
      deliver(
        `test alert ${mode}`,
        screens,
        (st) => st.alert?.level === mode && st.alert.source === 'test',
        () => admin('POST', '/api/settings/alerts/test', { mode }),
      );
    const steadyEnd = Date.now() + args.durationSec * 1000;
    for (let i = 0; i < edits.length; i++) await edit();
    const yellowAt = Date.now();
    // The isolated server is thrown away, a target must not keep a test alert on its boards.
    if (args.target)
      undo.push({
        what: 'test alert (all-clear)',
        run: () => admin('POST', '/api/settings/alerts/test', { mode: 'off' }),
      });
    await testAlert('yellow');
    // The server lets a test start at most every 30 s.
    await editFor(31_000 - (Date.now() - yellowAt));
    await testAlert('red');
    await sleep(3_000);
    await deliver(
      'all-clear',
      screens,
      (st) => st.alert?.level === 'none' && st.alert.clearedAt !== null,
      () => admin('POST', '/api/settings/alerts/test', { mode: 'off' }),
    );
    await editFor(steadyEnd - Date.now());
    const listed = (await admin('GET', '/api/screens')) as {
      items: { id: string; status: string }[];
    };
    const ours = new Set(screens.map((s) => s.id));
    const online = listed.items.filter((s) => ours.has(s.id) && s.status === 'online').length;
    check(online === screens.length, `admin sees ${online}/${screens.length} screens online`);
    check(live() === screens.length, `still connected: ${live()}/${screens.length}`);

    if (stack) {
      // ---- restart under running boards: the players' own back-off brings them back
      phase = 'restart';
      say(`\n[3] server restart (${args.outageSec} s down), boards keep running`);
      await stack.restart(args.outageSec * 1000);
      abort.signal.throwIfAborted();
      const upAt = Date.now();
      const back = () => screens.filter((s) => s.socketUp && s.helloAt >= upAt - 1_000).length;
      await until('sockets after restart', 75_000, () => back() === screens.length);
      check(
        back() === screens.length,
        `sockets back: ${back()}/${screens.length}, ${Date.now() - upAt} ms after the server was healthy`,
      );
      // Everybody is back: from here a drop, a refused request or a 503 is a failure again.
      phase = 'after-restart';
      await editSubtitle('change after the restart');

      // ---- the worst case: every screen connects in the same tick to a fresh server
      say('\n[4] server restart, then all boards connect in the same instant');
      phase = 'herd-restart';
      for (const s of screens) s.session!.stop();
      await stack.restart(0);
      abort.signal.throwIfAborted();
      for (const s of screens) {
        s.snap = null;
        s.socketUp = false;
      }
      // The server is up: nothing may fail while they all connect.
      phase = 'herd';
      const herdAt = Date.now();
      for (const s of screens) boot(s, base);
      await until('herd', 60_000, () => live() === screens.length);
      check(
        live() === screens.length,
        `boards live: ${live()}/${screens.length} in ${Date.now() - herdAt} ms`,
      );
      await editSubtitle('change after the herd');
      // One heartbeat round after the herd, so a late throttle would show.
      await sleep(32_000);
      check(live() === screens.length, `still connected: ${live()}/${screens.length}`);
    } else {
      say('\n[3-4] restart checks skipped: --target is a server this script does not control');
    }

    // ---- verdicts over the whole run
    say('\n[5] errors, drops, limits');
    const bad = unexpectedCalls(calls);
    const throttled =
      calls.filter((c) => c.status === 429).length +
      refusedUpgrades.filter((r) => r.status === 429).length +
      drops.filter((d) => d.code === 4429).length;
    check(throttled === 0, `429 / limit closes: ${throttled}`);
    check(bad.length === 0, `unexpected failed requests: ${bad.length} of ${calls.length}`);
    for (const c of bad.slice(0, 10)) say(`       ${c.endedIn} ${c.path} -> ${c.status}`);
    const unexpected = unexpectedDrops(drops);
    check(unexpected.length === 0, `sockets dropped outside the restarts: ${unexpected.length}`);
    const codes = drops.reduce<Record<string, number>>((m, d) => {
      const k = `${d.phase}:${d.code}`;
      m[k] = (m[k] ?? 0) + 1;
      return m;
    }, {});
    say(`       socket closes by phase:code ${JSON.stringify(codes)}`);
    say(
      `       refused upgrades: ${refusedUpgrades.length} ` +
        `(${[...new Set(refusedUpgrades.map((r) => r.status))].join(',') || 'none'})`,
    );

    say('\n[6] response times, ms (as seen by the clients, body included)');
    const groups = new Map<string, number[]>();
    for (const c of calls) {
      if (c.status === 0) continue;
      const key = c.path.replace(/\/(doctors|floors|screens)\/(?!pair$)[^/]+$/, '/$1/:id');
      groups.set(key, [...(groups.get(key) ?? []), c.ms]);
    }
    for (const [key, ms] of [...groups].sort())
      say(`       ${key.padEnd(40)} ${JSON.stringify(summarize(ms))}`);

    if (stack) {
      const lines = stack.logs();
      const times = lines.flatMap(({ line }) =>
        line.msg === 'request completed' ? [Number(line.responseTime)] : [],
      );
      say(`       server-side, all requests              ${JSON.stringify(summarize(times))}`);
      const errors = lines.filter(({ line }) => Number(line.level) >= 50);
      const warnings = new Map<string, number>();
      for (const { line } of lines) {
        if (Number(line.level) !== 40) continue;
        warnings.set(String(line.msg), (warnings.get(String(line.msg)) ?? 0) + 1);
      }
      check(errors.length === 0, `server log errors: ${errors.length}`);
      for (const e of errors.slice(0, 5)) say(`       ${String(e.line.msg)}`);
      for (const [msg, count] of warnings) say(`       server warning x${count}: ${msg}`);

      const peak = (p?: Phase) =>
        Math.round(Math.max(0, ...memory.filter((m) => !p || m.phase === p).map((m) => m.mb)));
      const steady = memory.filter((m) => m.phase === 'steady');
      say('\n[7] server memory (RSS), MB');
      say(
        `       idle ${Math.round(idleMb ?? 0)}, pairing peak ${peak('pairing')}, ` +
          `steady first ${Math.round(steady[0]?.mb ?? 0)} / last ${Math.round(steady.at(-1)?.mb ?? 0)} ` +
          `/ peak ${peak('steady')}, herd peak ${peak('herd')}, overall peak ${peak()}`,
      );
    }
  } catch (err) {
    if (!abort.signal.aborted) throw err;
  } finally {
    await teardown();
  }

  if (abort.signal.aborted) {
    say('\nINTERRUPTED');
    process.exitCode = 130;
    setTimeout(() => process.exit(), 5_000).unref();
    return;
  }
  say(failures.length ? `\nFAILED (${failures.length})` : '\nPASSED');
  // Let the process end by itself (embedded-postgres has exit hooks); a stray player timer or
  // keep-alive socket must not hold it.
  process.exitCode = failures.length ? 1 : 0;
  setTimeout(() => process.exit(), 5_000).unref();
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
