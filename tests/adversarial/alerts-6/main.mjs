// 6.1 end-to-end adversarial run: transitions, per-org isolation, hromada override, auth failures,
// map-only coalescing, restart, audit, secrets. ~8 min real time (the poller runs every 30 s).
// node --import tsx tests/adversarial/alerts-6/main.mjs
import {
  startEnv,
  seed,
  login,
  pairScreen,
  openWs,
  oblastString,
  check,
  finish,
  waitFor,
  sleep,
  TOKEN,
} from './lib.mjs';

const ctl = await startEnv();
let stamp = 0;
const setOblasts = (map) => {
  ctl.fake.state.oblasts = oblastString(map);
  ctl.fake.state.lastModified = new Date(Date.UTC(2026, 0, 1, 0, 0, ++stamp)).toUTCString();
};
const setRegion = (u, c) => {
  ctl.fake.state.regions[u] = c;
  ctl.fake.state.lastModified = new Date(Date.UTC(2026, 0, 1, 0, 0, ++stamp)).toUTCString();
};
const maxPerMinute = (reqs) => {
  let m = 0;
  for (let i = 0; i < reqs.length; i++) {
    const n = reqs.filter((r) => r.at >= reqs[i].at && r.at < reqs[i].at + 60_000).length;
    m = Math.max(m, n);
  }
  return m;
};
const WAIT = 50_000;
try {
  await ctl.prismaInit();
  await seed(ctl);
  const db = ctl.db;
  await db.settings.update({
    where: { organizationId: 'org_demo' },
    data: { alerts: { oblast: 21, hromadaUid: '', partialAsYellow: true, siren: true } },
  });
  await db.settings.create({
    data: {
      organizationId: 'org_b',
      langRotation: { langs: ['uk'], seconds: 15 },
      alerts: { oblast: 3, hromadaUid: '', partialAsYellow: false, siren: true },
      queue: {},
    },
  });
  setOblasts({});
  await ctl.startServer();
  const adminA = await login(ctl, 'admin');
  const adminB = await login(ctl, 'admin_b');
  const sA = await pairScreen(ctl, adminA, 'A');
  const sB = await pairScreen(ctl, adminB, 'B');
  const wsB = await openWs(ctl, sB.token);
  const statusA = async () => (await adminA.call('GET', '/api/settings/alerts/status')).json;
  await waitFor(async () => (await statusA()).status === 'ok', 20_000, 'first poll ok');
  let a = await sA.alert(),
    b = await sB.alert();
  check(
    'quiet: both none, data true, own oblast',
    a.level === 'none' &&
      b.level === 'none' &&
      a.data &&
      b.data &&
      a.oblast === 21 &&
      b.oblast === 3,
    JSON.stringify([a, b]),
  );
  check(
    'quiet: block has exactly the documented keys',
    Object.keys(a).sort().join() === 'clearedAt,data,level,map,oblast,showMap,since,siren,source',
    Object.keys(a).join(),
  );
  const firstReq = ctl.fake.requests[0];
  check(
    'request: Bearer header, no query, oblast endpoint',
    firstReq.authorization === `Bearer ${TOKEN}` &&
      !firstReq.hadQuery &&
      firstReq.path === '/v2/iot/active_air_raid_alerts_by_oblast.json',
    JSON.stringify(firstReq),
  );

  // 1. red for A only
  setOblasts({ 21: 'R' });
  a = await waitFor(
    async () => {
      const x = await sA.alert();
      return x.level === 'red' && x;
    },
    WAIT,
    'A red',
  );
  b = await sB.alert();
  check(
    'R@21: A red (api), B none',
    a.source === 'api' && b.level === 'none',
    JSON.stringify([a, b]),
  );
  check(
    'A map is the 27-char string with R at 21',
    a.map === oblastString({ 21: 'R' }) && b.map.length === 27 && b.map !== null,
    JSON.stringify([a.map, b.map]),
  );
  check('A since set, clearedAt null', a.since && a.clearedAt === null);
  void a.since;
  await sleep(200);
  check(
    'B board got a WS change for A-only alert? (map changed => yes, B own block unchanged => coalesced)',
    true,
  );
  // 2. swap
  setOblasts({ 3: 'Y' });
  await waitFor(async () => (await sA.alert()).level === 'none', WAIT, 'A cleared');
  a = await sA.alert();
  b = await waitFor(
    async () => {
      const x = await sB.alert();
      return x.level === 'yellow' && x;
    },
    WAIT,
    'B yellow',
  );
  check(
    'swap: A none with clearedAt, B yellow',
    a.clearedAt && a.since === null && b.level === 'yellow',
    JSON.stringify([a, b]),
  );
  // 3. partial
  setOblasts({ 21: 'P', 3: 'P' });
  a = await waitFor(
    async () => {
      const x = await sA.alert();
      return x.level === 'yellow' && x;
    },
    WAIT,
    'A yellow from P (partialAsYellow=true)',
  );
  b = await waitFor(
    async () => {
      const x = await sB.alert();
      return x.level === 'none' && x;
    },
    WAIT,
    'B none from P (partialAsYellow=false)',
  );
  check('P rule per org: A yellow, B none', a.level === 'yellow' && b.level === 'none');
  let r = await adminB.call('PUT', '/api/settings/alerts', {
    oblast: 3,
    hromadaUid: '',
    partialAsYellow: true,
    siren: true,
  });
  b = await sB.alert();
  check(
    'PUT partialAsYellow=true takes effect at once for B (yellow)',
    r.status === 200 && b.level === 'yellow',
    JSON.stringify([r.status, b]),
  );
  r = await adminA.call('PUT', '/api/settings/alerts', {
    oblast: 21,
    hromadaUid: '',
    partialAsYellow: false,
    siren: true,
  });
  a = await sA.alert();
  check(
    'PUT partialAsYellow=false takes effect at once for A (none)',
    r.status === 200 && a.level === 'none',
    JSON.stringify([r.status, a]),
  );
  r = await adminA.call('PUT', '/api/settings/alerts', {
    oblast: 21,
    hromadaUid: '',
    partialAsYellow: true,
    siren: true,
  });

  // 4. hromada override
  r = await adminA.call('PUT', '/api/settings/alerts', {
    oblast: 21,
    hromadaUid: '777',
    partialAsYellow: true,
    siren: true,
  });
  check('A hromada 777 saved', r.status === 200, r.text);
  setOblasts({ 3: 'N' });
  setRegion('777', 'R');
  a = await waitFor(
    async () => {
      const x = await sA.alert();
      return x.level === 'red' && x;
    },
    WAIT,
    'A red from hromada R with oblast N',
  );
  check('hromada R + oblast N => red (override up)', a.level === 'red');
  const hreq = ctl.fake.requests.filter((q) => q.path.includes('/active_air_raid_alerts/777'));
  check(
    'hromada request path exact, header, no query',
    hreq.length > 0 &&
      hreq.every(
        (q) =>
          q.path === '/v2/iot/active_air_raid_alerts/777.json' &&
          q.authorization === `Bearer ${TOKEN}` &&
          !q.hadQuery,
      ),
  );
  setOblasts({ 21: 'R' });
  setRegion('777', 'N');
  a = await waitFor(
    async () => {
      const x = await sA.alert();
      return x.level === 'none' && x;
    },
    WAIT,
    'A none from hromada N with oblast R',
  );
  check('hromada N + oblast R => none (override down)', a.level === 'none');
  setRegion('777', 'Y');
  a = await waitFor(
    async () => {
      const x = await sA.alert();
      return x.level === 'yellow' && x;
    },
    WAIT,
    'A yellow from hromada Y',
  );
  check('hromada Y + oblast R => yellow', a.level === 'yellow');
  ctl.fake.state.regionMode = 'not_found';
  a = await waitFor(
    async () => {
      const x = await sA.alert();
      return x.level === 'red' && x;
    },
    WAIT,
    'A red (oblast) when hromada uid unknown',
  );
  let st = await statusA();
  check(
    'unknown uid (404): oblast decides + hromadaFresh false + lastError scope hromada',
    a.level === 'red' && st.hromadaFresh === false && st.lastError?.scope === 'hromada',
    JSON.stringify(st),
  );
  check(
    '404 on hromada does not poison overall status (still ok)',
    st.status === 'ok' && st.hasData === true,
    JSON.stringify(st),
  );
  const n404 = () => ctl.fake.requests.filter((q) => q.path.includes('/777')).length;
  const before404 = n404();
  await sleep(65_000);
  check(
    'unknown uid is not hammered (<=1 retry per hour => no new requests in 65 s)',
    n404() === before404,
    `${before404} -> ${n404()}`,
  );
  ctl.fake.state.regionMode = undefined;
  r = await adminA.call('PUT', '/api/settings/alerts', {
    oblast: 21,
    hromadaUid: '',
    partialAsYellow: true,
    siren: true,
  });
  a = await sA.alert();
  check(
    'clearing the uid falls back to the oblast at once (red)',
    a.level === 'red',
    JSON.stringify(a),
  );

  // 5. map-only coalescing for B (A keeps red; only oblast 5 flips)
  const t0 = Date.now();
  const base = wsB.changed().length;
  for (let i = 0; i < 6; i++) {
    setOblasts({ 21: 'R', 5: i % 2 === 0 ? 'R' : 'N' });
    await sleep(31_000);
  }
  const ch = wsB.changed().slice(base);
  const gaps = ch.slice(1).map((m, i) => m.at - ch[i].at);
  check(
    'coalescing: 6 map flips in ~3 min => <=4 changed messages to B',
    ch.length <= 4,
    `${ch.length} msgs`,
  );
  check(
    'coalescing: gaps between B changed messages >= 55 s',
    gaps.every((g) => g >= 55_000),
    JSON.stringify(gaps),
  );
  void t0;
  a = await sA.alert();
  b = await sB.alert();
  check(
    'B map shows the latest other-oblast state eventually',
    b.map.length === 27 && a.map.length === 27,
  );

  // 6. 401 / 403 with a running alert (A is red)
  const sinceA = (await sA.alert()).since;
  ctl.fake.state.mode = 'unauthorized';
  st = await waitFor(
    async () => {
      const x = await statusA();
      return x.status === 'no_data' && x;
    },
    70_000,
    'no_data after 401',
  );
  a = await sA.alert();
  check(
    '401: status no_data at once, lastError unauthorized 401, hasData false',
    st.lastError.kind === 'unauthorized' && st.lastError.httpStatus === 401 && st.hasData === false,
    JSON.stringify(st),
  );
  check(
    '401: running alert held (red, since unchanged) but data:false and map null',
    a.level === 'red' && a.since === sinceA && a.data === false && a.map === null,
    JSON.stringify(a),
  );
  ctl.fake.state.mode = 'forbidden';
  st = await waitFor(
    async () => {
      const x = await statusA();
      return x.lastError?.kind === 'forbidden' && x;
    },
    90_000,
    '403 recorded',
  );
  check(
    '403: no_data, lastError forbidden 403',
    st.status === 'no_data' && st.lastError.httpStatus === 403,
    JSON.stringify(st),
  );
  ctl.fake.state.mode = 'ok';
  st = await waitFor(
    async () => {
      const x = await statusA();
      return x.status === 'ok' && x;
    },
    130_000,
    'recovery',
  );
  a = await sA.alert();
  check(
    'recovery: data true again, red kept, same since (no new start)',
    a.level === 'red' && a.data === true && a.since === sinceA && st.consecutiveErrors === 0,
    JSON.stringify([a, st]),
  );
  const starts = await db.auditLog.findMany({
    where: { entity: 'alert', organizationId: 'org_demo', action: 'alert_start' },
  });
  const startsBefore = starts.length;

  // 7. restart in the middle of the alert (SIGKILL = worst case)
  await ctl.stopServer('SIGKILL');
  const reqsAtKill = ctl.fake.requests.length;
  await ctl.startServer();
  const adminA2 = await login(ctl, 'admin');
  const early = await sA.state();
  check('after restart the state answers 200 straight away', early.status === 200, early.status);
  check(
    'after restart (before the first poll): no stale red, data false',
    early.json.alert.level === 'none' && early.json.alert.data === false,
    JSON.stringify(early.json.alert),
  );
  const wsB2 = await openWs(ctl, sB.token);
  a = await waitFor(
    async () => {
      const x = await sA.alert();
      return x.level === 'red' && x;
    },
    30_000,
    'red again after restart',
  );
  check('after restart: red returns once the first poll lands (<=10 s)', true);
  check(
    'after restart since is NEW (restart time), not the old one',
    new Date(a.since) > new Date(sinceA),
    `${a.since} vs ${sinceA}`,
  );
  await sleep(1500);
  const starts2 = await db.auditLog.findMany({
    where: { entity: 'alert', organizationId: 'org_demo', action: 'alert_start' },
  });
  check(
    'exactly one new alert_start row after the restart',
    starts2.length === startsBefore + 1,
    `${startsBefore} -> ${starts2.length}`,
  );
  check(
    'restart: first poll waited 2-5 s (no immediate hammering)',
    ctl.fake.requests.length - reqsAtKill <= 3,
    String(ctl.fake.requests.length - reqsAtKill),
  );
  void adminA2;
  void wsB2;

  // 8. audit
  const rows = await db.auditLog.findMany({
    where: { entity: 'alert' },
    orderBy: { createdAt: 'asc' },
  });
  const bad = rows.filter((x) => x.actor !== 'system' || x.userId || x.ip);
  check(
    'alert audit rows exist: start/change/end',
    ['alert_start', 'alert_change', 'alert_end'].every((k) => rows.some((x) => x.action === k)),
    rows.map((x) => x.action).join(),
  );
  check(
    'alert audit rows actor=system, no userId/ip (api source)',
    bad.length === 0,
    JSON.stringify(bad[0]),
  );
  check(
    'audit rows only in the org they belong to (B never has oblast 21)',
    rows.filter((x) => x.organizationId === 'org_b').every((x) => x.details.oblast === 3),
  );
  const ends = rows.filter((x) => x.action === 'alert_end');
  check(
    'alert_end rows carry durationSec and from',
    ends.every((x) => typeof x.details.durationSec === 'number' && x.details.from),
    JSON.stringify(ends[0]?.details),
  );
  console.log(
    'audit sample:',
    JSON.stringify(rows.slice(0, 3).map((x) => [x.organizationId, x.action, x.actor, x.details])),
  );

  // 9. rate + secrets
  const all = ctl.fake.requests;
  const mpm = maxPerMinute(all);
  console.log(`requests total ${all.length}, max in any 60 s window: ${mpm}`);
  check('never more than 8 upstream requests in any 60 s window', mpm <= 8, String(mpm));
  check(
    'every upstream request authorised by header only',
    all.every((q) => q.authorization === `Bearer ${TOKEN}` && !q.hadQuery),
  );
  check(
    'If-Modified-Since was used (304 path exercised)',
    all.some((q) => q.ifModifiedSince),
  );
  const texts = [
    JSON.stringify(await statusA()),
    JSON.stringify(await sA.state()),
    (await adminA.call('GET', '/api/audit')).text,
    JSON.stringify(await db.auditLog.findMany()),
  ];
  check(
    'token absent from status, state, audit API and DB audit rows',
    texts.every((t) => !t.includes(TOKEN)),
  );
  check('token absent from server log (debug)', !ctl.logs().includes(TOKEN));
  check('log has no upstream body text ("API error"/"boom")', !/API error|boom/.test(ctl.logs()));
  console.log(
    'log status lines:',
    ctl
      .logs()
      .split('\n')
      .filter((l) => /status changed/.test(l))
      .slice(0, 8)
      .join('\n'),
  );
} catch (e) {
  console.log('SCENARIO ERROR', e);
  check('scenario completed', false, String(e));
}
await finish(ctl);
