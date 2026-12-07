// End-to-end adversarial run of the Ukraine Alarm integration (ADR 0015) against the BUILT server:
// transitions, per-org isolation, a selected district, ignored alert types and Crimea, auth failures,
// the request budget, secrets. ~6 min real time (the poller runs every 30 s). NOT run in CI.
//   npm run build -w @medtablo/server && node --import tsx tests/adversarial/alerts-6/main.mjs
import path from 'node:path';
import {
  startEnv,
  seed,
  login,
  pairScreen,
  setAlerts,
  check,
  finish,
  waitFor,
  root,
  TOKEN,
} from './lib.mjs';

const ctl = await startEnv();
const maxPerMinute = (reqs) => {
  let m = 0;
  for (const r of reqs)
    m = Math.max(m, reqs.filter((x) => x.at >= r.at && x.at < r.at + 60_000).length);
  return m;
};
// An alert ends only after two successive polls without it (30 s each).
const WAIT = 110_000;
try {
  const { alertEntry } = await import(path.join(root, 'apps/server/src/alerts/fake-upstream.ts'));
  const { listForOblast } = await import(
    path.join(root, 'apps/server/src/alerts/regions/regions.ts')
  );
  const kharkivDistrict = listForOblast(21).find((r) => r.type === 'District');
  await ctl.prismaInit();
  await seed(ctl);
  const db = ctl.db;
  await db.settings.update({
    where: { organizationId: 'org_demo' },
    data: { alerts: { oblast: 21, regionId: null, partialAsYellow: true, siren: true } },
  });
  await db.settings.create({
    data: {
      organizationId: 'org_b',
      langRotation: { langs: ['uk'], seconds: 15 },
      alerts: { oblast: 3, regionId: null, partialAsYellow: false, siren: true },
      queue: {},
    },
  });
  await setAlerts(ctl, {});
  await ctl.startServer();
  const adminA = await login(ctl, 'admin');
  const adminB = await login(ctl, 'admin_b');
  const sA = await pairScreen(ctl, adminA, 'A');
  const sB = await pairScreen(ctl, adminB, 'B');
  const statusA = async () => (await adminA.call('GET', '/api/settings/alerts/status')).json;
  const level = async (s, want, what) =>
    waitFor(async () => (await s.alert()).level === want && (await s.alert()), WAIT, what);

  await waitFor(async () => (await statusA()).status === 'ok', WAIT, 'first poll ok');
  const first = ctl.fake.requests[0];
  check(
    'the first request: GET /api/v3/alerts, key as is (no Bearer), no query',
    first.path === '/api/v3/alerts' && first.authorization === TOKEN && !first.hadQuery,
    JSON.stringify(first),
  );
  let a = await sA.alert();
  check(
    'quiet: none, data true, map has 27 chars',
    a.level === 'none' && a.data && a.map?.length === 27,
  );

  // 1. an oblast-level red for A only; B (another oblast) is untouched; the map shows both
  await setAlerts(ctl, { 21: 'R', 13: 'Y' });
  a = await level(sA, 'red', 'A red');
  const b = await sB.alert();
  check('A red, B none (per-organization isolation)', a.level === 'red' && b.level === 'none');
  check(
    'the map carries ALL oblasts from one answer',
    a.map[21] === 'R' && a.map[13] === 'Y' && b.map === a.map,
    a.map,
  );
  check('Crimea/Sevastopol are "no data" (U), not N', a.map[0] === 'U' && a.map[18] === 'U', a.map);

  // 2. a single district of A's oblast: partial -> yellow (partialAsYellow true for A)
  await setAlerts(ctl, { 21: 'P' });
  a = await level(sA, 'yellow', 'A partial yellow');
  check('partial alert in the oblast => yellow (A partialAsYellow)', a.level === 'yellow');

  // 3. B does not show partial (partialAsYellow false) even when its own oblast is partial
  await setAlerts(ctl, { 3: 'P' });
  await level(sA, 'none', 'A none');
  check('B partial with partialAsYellow=false => none', (await sB.alert()).level === 'none');

  // 4. a selected district overrides the oblast: only that district is red
  let r = await adminA.call('PUT', '/api/settings/alerts', {
    oblast: 21,
    regionId: kharkivDistrict.id,
    partialAsYellow: true,
    siren: true,
    sirenSeconds: 30,
    showMap: true,
  });
  check('district saved', r.status === 200, r.text);
  ctl.fake.state.alerts = [alertEntry(kharkivDistrict.id, 'Red', { regionType: 'District' })];
  await level(sA, 'red', 'A red from its district');
  check('the selected district red => red', (await sA.alert()).level === 'red');
  r = await adminA.call('PUT', '/api/settings/alerts', {
    oblast: 21,
    regionId: 'not-a-region',
    partialAsYellow: true,
    siren: true,
    sirenSeconds: 30,
    showMap: true,
  });
  check(
    'a made-up region id is refused (400/422)',
    r.status === 400 || r.status === 422,
    String(r.status),
  );

  // 5. ARTILLERY and the test region 0 / Crimea 9999 are not alerts
  ctl.fake.state.alerts = [
    alertEntry('22', 'Red', { type: 'ARTILLERY' }),
    alertEntry('9999', 'Red'),
    alertEntry('0', 'Red'),
  ];
  await level(sA, 'none', 'ARTILLERY/Crimea/0 ignored');
  check(
    'ARTILLERY, Crimea (9999) and region 0 never raise an alert',
    (await sA.alert()).level === 'none',
  );
  await adminA.call('PUT', '/api/settings/alerts', {
    oblast: 21,
    regionId: null,
    partialAsYellow: true,
    siren: true,
    sirenSeconds: 30,
    showMap: true,
  });

  // 6. 401 and 403: no data at once, the schedule keeps working
  await setAlerts(ctl, {});
  ctl.fake.state.mode = 'unauthorized';
  await waitFor(
    async () => (await statusA()).lastError?.kind === 'auth',
    5 * 60_000,
    '401 seen',
    5000,
  );
  let st = await statusA();
  check(
    '401: kind auth, no_data, no key in the status',
    st.status === 'no_data' && !JSON.stringify(st).includes(TOKEN),
    JSON.stringify(st),
  );
  const sa = await sA.state();
  check(
    '401: the board still gets the schedule',
    sa.status === 200 && Array.isArray(sa.json.doctors) && sa.json.alert.data === false,
  );
  ctl.fake.state.mode = 'ok';

  // 7. budget and secrets
  const all = ctl.fake.requests;
  const m = maxPerMinute(all);
  console.log(`requests: ${all.length}, max per 60 s = ${m}`);
  check('never more than 2 requests in any minute', m <= 2, String(m));
  check('the key is absent from the server log', !ctl.logs().includes(TOKEN));
  check('the key is absent from every status', !JSON.stringify(await statusA()).includes(TOKEN));
  void db;
} catch (e) {
  console.log('SCENARIO ERROR', e);
  check('scenario completed', false, String(e));
}
await finish(ctl);
