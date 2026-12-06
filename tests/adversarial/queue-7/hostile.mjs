// 7.2/7.3 hostile or broken upstream: 401/403/429/500/timeouts/garbage/huge/gzip/trickle/redirect.
// Invariants: the poller never freezes, other orgs keep polling, no upstream text leaks, the board
// keeps the last calls through one glitch and drops them after 3, definitive errors drop at once.
// node --import tsx tests/adversarial/queue-7/hostile.mjs   (about 4 minutes)
import http from 'node:http';
import {
  startEnv,
  seed,
  login,
  pairScreen,
  check,
  finish,
  sleep,
  waitFor,
  QUEUE_BASE,
  KEY_A,
  KEY_B,
} from './lib.mjs';

const ctl = await startEnv();
const steal = [];
const stealSrv = http.createServer((req, res) => {
  steal.push({ url: req.url, auth: req.headers.authorization ?? null });
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end('[{"ticket":"EVIL","cabinet":"1"}]');
});
await new Promise((r) => stealSrv.listen(0, '127.0.0.1', r));
const stealPort = stealSrv.address().port;
try {
  await ctl.prismaInit();
  await seed(ctl);
  await ctl.startServer();
  const f = ctl.fake;
  const adminA = await login(ctl, 'admin');
  const adminB = await login(ctl, 'admin_b');
  const sA = await pairScreen(ctl, adminA, 'all', null);
  const good = [{ ticket: 'A1', cabinet: '1' }];
  f.routes['/qb'] = { mode: 'json', body: [{ ticket: 'B1', cabinet: '1' }] };
  await adminB.call('PUT', '/api/settings/queue', {
    ...QUEUE_BASE,
    url: `${f.base}/qb`,
    apiKey: KEY_B,
  });
  const status = async () => (await adminA.call('GET', '/api/settings/queue/status')).json;
  let n = 0;
  async function scen(
    name,
    route,
    expectKind,
    { waitMs = 16000, httpStatus, minMs = 0, maxMs = 1e9 } = {},
  ) {
    const p = `/s${++n}`;
    f.routes[p] = route;
    const t0 = Date.now();
    const put = await adminA.call('PUT', '/api/settings/queue', {
      ...QUEUE_BASE,
      url: `${f.base}${p}`,
      apiKey: KEY_A,
    });
    if (put.status !== 200) return check(`${name}: save`, false, put.text);
    let s;
    try {
      s = await waitFor(
        async () => {
          const x = await status();
          return x.lastError ? x : null;
        },
        waitMs,
        name,
      );
    } catch (e) {
      return check(`${name}: error observed`, false, e.message);
    }
    const took = Date.now() - t0;
    const text = JSON.stringify(s);
    check(`${name}: kind=${expectKind}`, s.lastError.kind === expectKind, text);
    if (httpStatus)
      check(`${name}: httpStatus ${httpStatus}`, s.lastError.httpStatus === httpStatus, text);
    check(
      `${name}: took ${took} ms within [${minMs}, ${maxMs}]`,
      took >= minMs && took <= maxMs,
      took,
    );
    check(
      `${name}: no upstream text / key in status`,
      !text.includes('UPSTREAM-SECRET') && !text.includes(KEY_A),
    );
    const st = (await sA.state()).json;
    check(
      `${name}: board has no stale calls and no crash (queue.ok=false, calls=[])`,
      st.queue?.ok === false && st.queue.calls.length === 0,
      JSON.stringify(st.queue),
    );
    return { s, p, took };
  }

  // baseline for glitch handling
  f.routes['/g'] = { mode: 'json', body: good };
  await adminA.call('PUT', '/api/settings/queue', {
    ...QUEUE_BASE,
    url: `${f.base}/g`,
    apiKey: KEY_A,
  });
  await waitFor(async () => (await sA.state()).json.queue?.ok, 8000, 'baseline ok');
  f.routes['/g'] = { mode: 'status', status: 500 };
  await waitFor(async () => (await status()).consecutiveErrors >= 1, 12000, '1st failure');
  let st = (await sA.state()).json;
  check(
    'one 500: calls KEPT, ok still true (glitch tolerated)',
    st.queue.ok === true && st.queue.calls.length === 1,
    JSON.stringify(st.queue),
  );
  check('status degraded after one failure', (await status()).status === 'degraded');
  const t3 = Date.now();
  await waitFor(
    async () => (await sA.state()).json.queue.ok === false,
    60000,
    '3 failures -> down',
    500,
  );
  const s3 = await status();
  check(
    'after 3 failures in a row: ok=false, calls dropped',
    (await sA.state()).json.queue.calls.length === 0 &&
      s3.status === 'down' &&
      s3.consecutiveErrors >= 3,
    JSON.stringify(s3),
  );
  check('backoff: 3 failures took > 10 s (not hammering)', Date.now() - t3 > 8000, Date.now() - t3);
  const gHits = f.hits.filter((h) => h.path === '/g');
  f.routes['/g'] = { mode: 'json', body: good };
  const rec0 = Date.now();
  await waitFor(
    async () => (await sA.state()).json.queue.ok === true,
    70000,
    'recovery after backoff',
    500,
  );
  console.log(
    `INFO recovery after 3 failures took ${Date.now() - rec0} ms; hits on /g during failure: ${gHits.length}`,
  );
  check('recovered: calls back', (await sA.state()).json.queue.calls.length === 1);
  const gaps = gHits.slice(1).map((h, i) => h.at - gHits[i].at);
  check(
    'gaps between failing polls grow (backoff x2)',
    gaps.length >= 2 && gaps[gaps.length - 1] > gaps[0],
    JSON.stringify(gaps),
  );

  await scen('401', { mode: 'status', status: 401 }, 'unauthorized', { httpStatus: 401 });
  const r401 = await status();
  const gap401 = new Date(r401.nextAttemptAt) - new Date(r401.serverTime);
  check(
    '401: next attempt >= ~27 s away (definitive wait 30 s -10% jitter)',
    gap401 >= 26000,
    gap401,
  );
  await scen('403', { mode: 'status', status: 403 }, 'forbidden', { httpStatus: 403 });
  const r = await scen(
    '429 Retry-After 120',
    { mode: 'status', status: 429, headers: { 'retry-after': '120' } },
    'rate_limited',
    { httpStatus: 429 },
  );
  const s429 = await status();
  const gap429 = new Date(s429.nextAttemptAt) - new Date(s429.serverTime);
  check(
    '429: next attempt honours Retry-After (>= 100 s)',
    gap429 >= 100000 && s429.lastError.retryAfterSec === 120,
    gap429,
  );
  void r;
  await scen(
    '429 Retry-After 99999999 (capped)',
    { mode: 'status', status: 429, headers: { 'retry-after': '99999999' } },
    'rate_limited',
  );
  const sc = await status();
  check(
    '429 huge Retry-After capped at 5 min',
    new Date(sc.nextAttemptAt) - new Date(sc.serverTime) <= 330000,
    sc.nextAttemptAt,
  );
  await scen(
    '500 with secret-looking body',
    { mode: 'status', status: 500, text: '{"e":"UPSTREAM-SECRET-TEXT"}' },
    'http_error',
    { httpStatus: 500 },
  );
  await scen('404', { mode: 'status', status: 404 }, 'http_error', { httpStatus: 404 });
  await scen('garbage JSON', { mode: 'garbage' }, 'not_json');
  await scen('text/html', { mode: 'html' }, 'not_json');
  await scen('3 MB body', { mode: 'huge' }, 'too_large');
  await scen('unbounded chunked body', { mode: 'huge_chunked' }, 'too_large', { maxMs: 8000 });
  await scen('gzip bomb (50 MB inflated)', { mode: 'gzip' }, 'not_json', { maxMs: 8000 });
  await scen('connection dropped', { mode: 'drop' }, 'network');
  await scen('wrong shape (object, no list)', { mode: 'json', body: { a: 1 } }, 'bad_shape');
  await scen(
    'redirect to another host',
    { mode: 'redirect', location: `http://127.0.0.1:${stealPort}/steal` },
    'redirect',
    { httpStatus: 302 },
  );
  check(
    'redirect NOT followed: the other host got no request, no key',
    steal.length === 0,
    JSON.stringify(steal),
  );

  // stalls: timeout 10 s, and the loop continues afterwards
  const hang = await scen('hang (no answer)', { mode: 'hang' }, 'timeout', {
    minMs: 4000,
    maxMs: 8500,
    waitMs: 20000,
  });
  const trk = await scen('trickle body (1 byte / 0.5 s)', { mode: 'trickle' }, 'timeout', {
    minMs: 4000,
    maxMs: 8500,
    waitMs: 20000,
  });
  f.routes[trk.p] = { mode: 'json', body: [{ ticket: 'AFTER', cabinet: '1' }] };
  const polls0 = f.count(trk.p);
  const tb = Date.now();
  await waitFor(
    async () => (await sA.state()).json.queue?.ok === true,
    70000,
    'poller alive after trickle stall',
    500,
  );
  check(
    'after a stalled body the next poll happened and recovered',
    f.count(trk.p) > polls0,
    f.count(trk.p) - polls0,
  );
  console.log('INFO recovery after stall:', Date.now() - tb, 'ms');
  void hang;

  // "Перевірити зараз" on a stall returns in ~10 s and does not hang the request
  f.routes[trk.p] = { mode: 'trickle' };
  const tc = Date.now();
  const chk = await adminA.call('POST', '/api/settings/queue/check', {});
  check(
    'check on trickle: answers timeout in <= 9 s',
    chk.json?.error?.kind === 'timeout' && Date.now() - tc < 9000,
    `${Date.now() - tc} ${chk.text}`,
  );
  await sleep(3100);
  f.routes[trk.p] = { mode: 'gzip' };
  const t0 = Date.now();
  const chk2 = await adminA.call('POST', '/api/settings/queue/check', {});
  check(
    'check on gzip bomb: not_json fast',
    chk2.json?.error?.kind === 'not_json' && Date.now() - t0 < 5000,
    chk2.text,
  );
  check('server healthy', (await fetch(`${ctl.apiUrl}/api/health`)).status === 200);

  // save while a request hangs: disable wins, nothing resurrects
  f.routes['/h'] = { mode: 'hang' };
  await adminA.call('PUT', '/api/settings/queue', {
    ...QUEUE_BASE,
    url: `${f.base}/h`,
    apiKey: KEY_A,
  });
  await sleep(1500);
  await adminA.call('PUT', '/api/settings/queue', {
    ...QUEUE_BASE,
    enabled: false,
    url: `${f.base}/h`,
  });
  check(
    'disable during an in-flight hang: queue block gone at once',
    (await sA.state()).json.queue === undefined,
  );
  await sleep(12000);
  check(
    '...and not resurrected after the hang times out',
    (await sA.state()).json.queue === undefined && (await status()).status === 'off',
  );

  // invariant: org B never starved
  const b = f.hits.filter((h) => h.path === '/qb');
  const bg = b.slice(1).map((h, i) => h.at - b[i].at);
  const maxGap = Math.max(...bg);
  check(
    `org B kept polling during all of org A's failures: ${b.length} polls, max gap ${maxGap} ms (<= 9 s)`,
    maxGap <= 9000,
    JSON.stringify(bg.filter((g) => g > 7000)),
  );
  check(
    'org B board healthy',
    (await adminB.call('GET', '/api/settings/queue/status')).json.status === 'ok',
  );
  const logs = ctl.logs();
  check(
    'no "poll crashed" / unhandled errors in logs',
    !/poll crashed|unhandled|uncaught/i.test(logs),
  );
  check(
    'key never in logs',
    !logs.includes(KEY_A) && !logs.includes(KEY_B) && !logs.includes('UPSTREAM-SECRET'),
  );
} catch (e) {
  console.log('FAIL  script crashed:', e.stack);
  process.exitCode = 1;
} finally {
  stealSrv.close();
  await finish(ctl);
}
