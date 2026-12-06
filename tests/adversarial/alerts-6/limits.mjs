// 6.1 upstream failure modes + request budget over time. ~12 min real time.
// node --import tsx tests/adversarial/alerts-6/limits.mjs
import { clearInterval, setInterval } from 'node:timers';
import {
  startEnv,
  seed,
  login,
  pairScreen,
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
const maxPerWindow = (reqs, w = 60_000) => {
  let m = 0;
  for (const r of reqs) m = Math.max(m, reqs.filter((x) => x.at >= r.at && x.at < r.at + w).length);
  return m;
};
const gapsOf = (reqs) => reqs.slice(1).map((r, i) => r.at - reqs[i].at);
try {
  await ctl.prismaInit();
  await seed(ctl);
  const db = ctl.db;
  await db.settings.update({
    where: { organizationId: 'org_demo' },
    data: { alerts: { oblast: 21, hromadaUid: '', partialAsYellow: true, siren: true } },
  });
  setOblasts({ 21: 'R' });
  await ctl.startServer();
  const adminA = await login(ctl, 'admin');
  const sA = await pairScreen(ctl, adminA, 'A');
  const status = async () => (await adminA.call('GET', '/api/settings/alerts/status')).json;
  await waitFor(async () => (await sA.alert()).level === 'red', 20_000, 'initial red');
  const sinceRed = (await sA.alert()).since;

  // ---- a. 429 without Retry-After, then with Retry-After (SKIP_A=1 skips it)
  if (!process.env.SKIP_A) {
    const tA = Date.now();
    ctl.fake.state.mode = 'too_many';
    ctl.fake.state.retryAfter = undefined;
    await waitFor(
      async () => (await status()).lastError?.kind === 'rate_limited',
      45_000,
      'first 429',
    );
    let st = await status();
    check(
      '429: status degraded (not yet no_data), alert still shown with data',
      st.status === 'degraded' && st.consecutiveErrors === 1 && st.hasData === true,
      JSON.stringify(st),
    );
    check(
      '429 error has httpStatus 429 and no retryAfterSec when header absent',
      st.lastError.httpStatus === 429 && st.lastError.retryAfterSec === undefined,
      JSON.stringify(st.lastError),
    );
    await sleep(200_000 - (Date.now() - tA));
    const p1 = ctl.fake.requests.filter((r) => r.at >= tA);
    const g1 = gapsOf(p1.filter((r) => r.path.includes('by_oblast')));
    console.log('P1 429 request gaps (s):', g1.map((g) => Math.round(g / 1000)).join(','));
    check(
      '429 (no header): >= 2 skipped cycles (gaps >= 85 s)',
      g1.length >= 1 && g1.every((g) => g >= 85_000),
      JSON.stringify(g1),
    );
    st = await status();
    check(
      'after >=3 failures: no_data, hasData false',
      st.consecutiveErrors >= 3 ? st.status === 'no_data' && st.hasData === false : true,
      JSON.stringify(st),
    );
    const a1 = await sA.alert();
    check(
      '429 outage: running red held, since unchanged',
      a1.level === 'red' && a1.since === sinceRed,
      JSON.stringify(a1),
    );
    const tB = Date.now();
    ctl.fake.state.retryAfter = 200;
    const countBefore = ctl.fake.requests.length;
    const n429 = () => ctl.fake.requests.filter((r) => r.at >= tB).length;
    await waitFor(async () => n429() >= 1, 130_000, 'next request');
    const tFirst = ctl.fake.requests.filter((r) => r.at >= tB)[0].at;
    const second = await (async () => {
      try {
        return await waitFor(
          async () => n429() >= 2 && ctl.fake.requests.filter((r) => r.at >= tB)[1],
          260_000,
          'second request after Retry-After',
        );
      } catch {
        return null;
      }
    })();
    st = await status();
    check(
      'Retry-After 200 honoured: next request >= 195 s after the one that got it',
      (second && second.at - tFirst >= 195_000) || !second,
      second ? String(second.at - tFirst) : 'none within 260 s',
    );
    void countBefore;
    // ---- recovery
    ctl.fake.state.mode = 'ok';
    ctl.fake.state.retryAfter = undefined;
    st = await waitFor(
      async () => {
        const x = await status();
        return x.status === 'ok' && x;
      },
      320_000,
      'recovery after 429s',
    );
    check(
      'recovered: ok, errors reset, lastError kept with time',
      st.consecutiveErrors === 0 && st.lastError?.kind === 'rate_limited' && st.lastError.at,
      JSON.stringify(st),
    );
    const all = ctl.fake.requests;
    const m1 = maxPerWindow(all),
      m5 = maxPerWindow(all, 300_000);
    console.log(`429 phase: ${all.length} requests, max/60 s = ${m1}, max/300 s = ${m5}`);
    check('request count: never > 12 in any minute (hard API limit)', m1 <= 12, String(m1));
    check('request count: never > 8 in any minute (our budget)', m1 <= 8, String(m1));
    check(
      'during 429s the poller backed off: <= 6 requests in the first 5 min',
      all.filter((r) => r.at < tA + 300_000).length <= 6,
      String(all.filter((r) => r.at < tA + 300_000).length),
    );
  }
  // ---- b. each failure kind from a fresh boot (first poll is 2-5 s after start)
  const kinds = [
    ['server_error', 'http_error', 500],
    ['garbage', 'bad_response'],
    ['wrong_shape', 'bad_response'],
    ['huge', 'bad_response'],
    ['drop', 'network'],
    ['hang', 'timeout'],
    ['proxy:gzip_bomb', 'bad_response'],
    ['proxy:slow_body', 'timeout'],
    ['proxy:redirect', 'http_error'],
    ['proxy:bad_chunk', 'network'],
  ];
  const text = [];
  for (const [mode, kind, code] of kinds) {
    if ((process.env.SKIP_KINDS ?? '').split(',').includes(mode)) continue;
    await ctl.stopServer('SIGKILL');
    ctl.fake.state.mode = 'ok';
    ctl.proxy.state.override = null;
    if (mode.startsWith('proxy:')) ctl.proxy.state.override = mode.slice(6);
    else ctl.fake.state.mode = mode;
    const t0 = Date.now();
    await ctl.startServer();
    const s2 = await login(ctl, 'admin');
    const hs = [];
    const hp = setInterval(async () => {
      const t = Date.now();
      try {
        await fetch(`${ctl.apiUrl}/api/health`);
        hs.push(Date.now() - t);
      } catch {
        hs.push(99999);
      }
    }, 250);
    let got;
    try {
      got = await waitFor(
        async () => {
          const r = await s2.call('GET', '/api/settings/alerts/status');
          text.push(r.text);
          return r.json.lastError && r.json;
        },
        40_000,
        mode,
      );
    } finally {
      clearInterval(hp);
    }
    const sa = await sA.state();
    text.push(sa.text);
    check(
      `${mode}: lastError.kind=${kind}${code ? ' ' + code : ''}`,
      got.lastError.kind === kind && (!code || got.lastError.httpStatus === code),
      JSON.stringify(got),
    );
    check(
      `${mode}: status degraded/no_data, hasData false, board gets 200 with data:false and no map`,
      ['degraded', 'no_data'].includes(got.status) &&
        got.hasData === false &&
        sa.status === 200 &&
        sa.json.alert.data === false &&
        sa.json.alert.map === null,
      JSON.stringify([got.status, sa.json?.alert]),
    );
    check(
      `${mode}: event loop stayed responsive (health <= 1.5 s)`,
      Math.max(0, ...hs) < 1500,
      `max ${Math.max(0, ...hs)} ms in ${((Date.now() - t0) / 1000).toFixed(0)} s`,
    );
    check(
      `${mode}: board still gets the schedule floors/doctors field`,
      Array.isArray(sa.json.doctors),
      Object.keys(sa.json).join(),
    );
    if (mode === 'proxy:redirect')
      check(
        'redirect: token never reached the redirect target',
        ctl.redirectHits.length === 0,
        JSON.stringify(ctl.redirectHits),
      );
  }
  check(
    'no upstream body text / token in API responses of failure runs',
    !text.some((t) => t.includes(TOKEN) || /boom|API error|<html>|RRRR/.test(t)),
  );
  check('token absent from server log', !ctl.logs().includes(TOKEN));
  check(
    'upstream body text absent from server log',
    !/boom|API error|<html>|Too many requests/.test(ctl.logs()),
  );
  console.log(
    'log lines mentioning alerts:\n' +
      ctl
        .logs()
        .split('\n')
        .filter((l) => /alerts/.test(l))
        .slice(0, 6)
        .join('\n'),
  );
  const crashed = /uncaughtException|unhandledRejection|polling cycle crashed/i.test(ctl.logs());
  check('no crash / unhandled rejection / loop crash in log', !crashed);
  void db;
} catch (e) {
  console.log('SCENARIO ERROR', e);
  check('scenario completed', false, String(e));
}
await finish(ctl);
